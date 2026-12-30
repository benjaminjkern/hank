// Search what was actually said in the chat, for the part of it the model can no
// longer see: everything compaction has folded into the recap, and any earlier
// session. What is still in the replay is left out, since a hit there would only
// repeat what's already in front of it.
//
// It searches the words both sides said, not the machine's narration, widgets or
// tool results: those record what happened, and the rows they were about answer
// that better (an event timeline, a role's page).

import { prisma } from "@/server/db/prisma";
import type { Role } from "@/server/generated/prisma/client";
import { stripFocusRefTokens } from "@/shared/focusRefToken";
import { truncate } from "@/shared/utils/text";
import { stripWidgetMarker } from "@/shared/widgetMarker";

const MAX_MATCHES = 10;
// A matching message is quoted at length; the one either side of it is there to
// say what it was about.
const MATCH_CHARS = 900;
const NEIGHBOR_CHARS = 250;
// How much of a long message's excerpt sits ahead of the matched word.
const LEAD_IN_CHARS = 300;

export type SaidMessage = {
  role: typeof Role.USER | typeof Role.ASSISTANT;
  saidAt: Date;
  text: string;
  isMatch: boolean;
};

export type TranscriptSearch = {
  // How many messages matched in all; `passages` holds the closest of them.
  matchCount: number;
  // Runs of consecutive messages, newest run first, each in the order it was
  // said.
  passages: SaidMessage[][];
};

type SaidRow = {
  sessionId: string;
  role: typeof Role.USER | typeof Role.ASSISTANT;
  createdAt: Date;
  // Position among the session's said messages, so neighbors are adjacent
  // numbers.
  position: number;
  text: string;
  isMatch: boolean;
  matchCount: number;
};

// The words to look for: a quoted phrase stays together, everything else is one
// word each. A leading dash is dropped, because Postgres reads "-word" as "every
// message without this word".
export function searchTerms(query: string): string[] {
  const terms = (query.match(/"[^"]+"|[^\s"]+/g) ?? [])
    .map((term) => term.replace(/^-+/, ""))
    .filter((term) => /[\p{L}\p{N}]/u.test(term));
  return [...new Set(terms)];
}

// Messages matching any of `terms`, the ones matching the most terms first and
// newest first among equals. Matched on word stems, so "managing" finds
// "management".
export async function searchTranscript(args: {
  userId: string;
  // The conversation under way, whose replayed part is left out.
  sessionId: string;
  terms: string[];
}): Promise<TranscriptSearch> {
  // A session that has never been compacted is all still in the replay: its
  // cutoff is null, which fails the comparison and leaves every row out.
  //
  // Postgres reads a <job-ref/> or <focus-ref/> chip as markup and skips it, so
  // its label is lifted out before indexing. It skips a widget's hidden marker
  // the same way, which is what's wanted there.
  const rows = await prisma.$queryRaw<SaidRow[]>`
    WITH said AS (
      SELECT
        m.id, m."sessionId", m.role, m."createdAt",
        string_agg(b.block->>'text', E'\\n' ORDER BY b.n) AS text
      FROM "ChatMessage" m
      JOIN "ChatSession" s ON s.id = m."sessionId"
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(m.content) = 'array' THEN m.content ELSE '[]' END
      ) WITH ORDINALITY AS b(block, n)
      WHERE s."userId" = ${args.userId}
        AND m.role IN ('USER', 'ASSISTANT')
        AND (
          m."sessionId" <> ${args.sessionId}
          OR m."createdAt" <= (
            SELECT cutoff."createdAt" FROM "ChatMessage" cutoff
            WHERE cutoff.id = s."summarizedUpToMessageId"
          )
        )
        AND b.block->>'type' IN ('text', 'panel_edits')
        AND NOT starts_with(b.block->>'text', '<attachments>')
        AND NOT starts_with(b.block->>'text', '<file ')
      GROUP BY m.id
    ),
    numbered AS (
      SELECT
        said.*,
        row_number() OVER (
          PARTITION BY "sessionId" ORDER BY "createdAt", id
        )::int AS position,
        to_tsvector('english', regexp_replace(
          text, '<(?:job|focus)-ref[^>]*label="([^"]*)"[^>]*>', '\\1', 'g'
        )) AS words
      FROM said
      WHERE btrim(text) <> ''
    ),
    scored AS (
      SELECT numbered.*, (
        SELECT count(*) FROM unnest(${args.terms}::text[]) AS term
        WHERE words @@ websearch_to_tsquery('english', term)
      ) AS "termsMatched"
      FROM numbered
    ),
    matches AS (
      SELECT id, "sessionId", position, count(*) OVER ()::int AS "matchCount"
      FROM scored
      WHERE "termsMatched" > 0
      ORDER BY "termsMatched" DESC, "createdAt" DESC
      LIMIT ${MAX_MATCHES}
    )
    SELECT
      n."sessionId", n.role, n."createdAt", n.position, n.text,
      EXISTS (SELECT 1 FROM matches WHERE matches.id = n.id) AS "isMatch",
      (SELECT "matchCount" FROM matches LIMIT 1) AS "matchCount"
    FROM numbered n
    WHERE EXISTS (
      SELECT 1 FROM matches
      WHERE matches."sessionId" = n."sessionId"
        AND abs(matches.position - n.position) <= 1
    )
    ORDER BY n."createdAt", n.position
  `;

  const passages: SaidMessage[][] = [];
  let previous: SaidRow | undefined;
  for (const row of rows) {
    const continues =
      previous?.sessionId === row.sessionId &&
      previous.position + 1 === row.position;
    if (!continues) passages.push([]);
    const text = stripFocusRefTokens(stripWidgetMarker(row.text)).trim();
    passages[passages.length - 1].push({
      role: row.role,
      saidAt: row.createdAt,
      text: row.isMatch
        ? excerptAround(text, args.terms)
        : truncate(text, NEIGHBOR_CHARS),
      isMatch: row.isMatch,
    });
    previous = row;
  }
  return {
    matchCount: rows.at(0)?.matchCount ?? 0,
    passages: passages.reverse(),
  };
}

// Whether there is any chat beyond what the model can already see, so an empty
// search can say which kind of empty it is.
export async function hasChatBeyondReplay(args: {
  userId: string;
  sessionId: string;
}): Promise<boolean> {
  const [current, elsewhere] = await Promise.all([
    prisma.chatSession.findUnique({
      where: { id: args.sessionId },
      select: { summarizedUpToMessageId: true },
    }),
    prisma.chatMessage.findFirst({
      where: {
        sessionId: { not: args.sessionId },
        session: { userId: args.userId },
      },
      select: { id: true },
    }),
  ]);
  return current?.summarizedUpToMessageId != null || elsewhere !== null;
}

// The stretch of a long message around the first term it contains.
function excerptAround(text: string, terms: string[]): string {
  if (text.length <= MATCH_CHARS) return text;
  const at = firstMention(text.toLowerCase(), terms);
  const start = Math.max(0, at - LEAD_IN_CHARS);
  return `${start > 0 ? "…" : ""}${truncate(text.slice(start), MATCH_CHARS)}`;
}

// Where the first of the terms appears. The search matched on stems, so a term
// that isn't there as typed is looked for by its opening letters; the top of the
// message when even that misses.
function firstMention(lowerText: string, terms: string[]): number {
  const words = terms.map((t) => t.replaceAll('"', "").toLowerCase());
  for (const forms of [words, words.map((w) => w.slice(0, 5))]) {
    const found = forms.map((w) => lowerText.indexOf(w)).filter((i) => i >= 0);
    if (found.length > 0) return Math.min(...found);
  }
  return 0;
}
