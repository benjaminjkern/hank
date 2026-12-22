import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";

import { Prisma, PrismaClient } from "../../src/server/generated/prisma/client";

// What settled shortlist boards decided, read off ShortlistDecision: how Hank's
// proposals fared against the user's marks, and what became of the picks — a
// role search's board beside companies' boards, since the question is whether
// roles found by searching get acted on the way roles at a chosen company do.
//
//   pnpm decisions                    every non-admin account
//   pnpm decisions --with-admins      admin accounts too
//   pnpm decisions --user-email a@b   one account
//
// Read-only. Rows rebuilt from the event log have no proposal on file, so the
// proposal section only counts boards settled since proposals were kept.

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

const args = process.argv.slice(2);
const withAdmins = args.includes("--with-admins");
const emailAt = args.indexOf("--user-email");
const userEmail = emailAt >= 0 ? (args[emailAt + 1] ?? null) : null;

// Which accounts the report covers. One account named outright is shown
// whether or not it is an admin's.
const accounts = userEmail
  ? Prisma.sql`u."email" = ${userEmail}`
  : withAdmins
    ? Prisma.sql`TRUE`
    : Prisma.sql`NOT u."isAdmin"`;

type BoardKind = "search" | "company";
const KINDS: BoardKind[] = ["company", "search"];
const KIND_LABEL: Record<BoardKind, string> = {
  company: "company boards",
  search: "role search",
};

type DecisionCounts = {
  kind: BoardKind;
  boards: bigint;
  decisions: bigint;
  picked: bigint;
  held: bigint;
  closed: bigint;
  proposed: bigint;
  hank_picks: bigint;
  hank_picks_kept: bigint;
  hank_picks_held: bigint;
  hank_picks_closed: bigint;
  hank_others: bigint;
  hank_others_picked: bigint;
  passes_pulled_back: bigint;
};

type PickOutcomes = {
  kind: BoardKind;
  picks: bigint;
  started: bigint;
  applied: bigint;
  dropped: bigint;
};

type PulledBack = { kind: BoardKind; pass: string | null; roles: bigint };

type SearchRow = {
  created_at: Date;
  email: string | null;
  direction: string;
  live: number;
  kept: number;
  settled: boolean;
  picked: bigint;
  held: bigint;
  closed: bigint;
  waiting: bigint;
};

function pad(s: string, n: number) {
  return s.padEnd(n).slice(0, n);
}

// Counts come back as bigint, and absent when a board kind has no rows.
function share(part: bigint | undefined, whole: bigint | undefined): string {
  const p = Number(part ?? 0);
  const w = Number(whole ?? 0);
  if (w === 0) return "–";
  return `${p} of ${w} (${Math.round((p / w) * 100)}%)`;
}

function table(
  label: string,
  cell: (kind: BoardKind) => string,
  indent = 0,
): string {
  return (
    pad(`${" ".repeat(indent)}${label}`, 38) +
    KINDS.map((k) => pad(cell(k), 22)).join("")
  );
}

async function main() {
  const [counts, outcomes, pulledBack, searches] = await Promise.all([
    prisma.$queryRaw<DecisionCounts[]>`
      SELECT
        CASE WHEN sd."jobSearchId" IS NULL THEN 'company' ELSE 'search' END AS kind,
        -- One settle writes one instant: per company on a company's board,
        -- once for the whole board on a search's.
        count(DISTINCT (sd."userId", sd."decidedAt", CASE WHEN sd."jobSearchId" IS NULL THEN j."companyId" END)) AS boards,
        count(*) AS decisions,
        count(*) FILTER (WHERE sd."verdict" = 'PICK') AS picked,
        count(*) FILTER (WHERE sd."verdict" = 'BORDERLINE') AS held,
        count(*) FILTER (WHERE sd."verdict" = 'PASS') AS closed,
        count(*) FILTER (WHERE sd."agentVerdict" IS NOT NULL) AS proposed,
        count(*) FILTER (WHERE sd."agentVerdict" = 'PICK') AS hank_picks,
        count(*) FILTER (WHERE sd."agentVerdict" = 'PICK' AND sd."verdict" = 'PICK') AS hank_picks_kept,
        count(*) FILTER (WHERE sd."agentVerdict" = 'PICK' AND sd."verdict" = 'BORDERLINE') AS hank_picks_held,
        count(*) FILTER (WHERE sd."agentVerdict" = 'PICK' AND sd."verdict" = 'PASS') AS hank_picks_closed,
        count(*) FILTER (WHERE sd."agentVerdict" IN ('BORDERLINE', 'PASS')) AS hank_others,
        count(*) FILTER (WHERE sd."agentVerdict" IN ('BORDERLINE', 'PASS') AND sd."verdict" = 'PICK') AS hank_others_picked,
        count(*) FILTER (WHERE sd."agentVerdict" = 'PASS' AND sd."verdict" <> 'PASS') AS passes_pulled_back
      FROM "ShortlistDecision" sd
      JOIN "User" u ON u."id" = sd."userId"
      JOIN "JobInteraction" ji ON ji."id" = sd."jobInteractionId"
      JOIN "Job" j ON j."id" = ji."jobId"
      WHERE ${accounts}
      GROUP BY 1`,
    // Each role once, by the first board that picked it.
    prisma.$queryRaw<PickOutcomes[]>`
      WITH picks AS (
        SELECT DISTINCT ON (sd."jobInteractionId")
          sd."jobInteractionId",
          CASE WHEN sd."jobSearchId" IS NULL THEN 'company' ELSE 'search' END AS kind
        FROM "ShortlistDecision" sd
        JOIN "User" u ON u."id" = sd."userId"
        WHERE sd."verdict" = 'PICK' AND ${accounts}
        ORDER BY sd."jobInteractionId", sd."decidedAt"
      ), fate AS (
        SELECT p.kind, ji."status", ji."coverLetter", ji."shortAnswers",
          EXISTS (
            SELECT 1 FROM "JobEvent" e
            WHERE e."jobInteractionId" = ji."id" AND e."type" = 'APPLIED'
          ) AS applied
        FROM picks p JOIN "JobInteraction" ji ON ji."id" = p."jobInteractionId"
      )
      SELECT kind,
        count(*) AS picks,
        count(*) FILTER (
          WHERE applied OR "status" = 'APPLYING'
             OR "coverLetter" IS NOT NULL OR "shortAnswers" IS NOT NULL
        ) AS started,
        count(*) FILTER (WHERE applied) AS applied,
        count(*) FILTER (WHERE NOT applied AND "status" IN ('CLOSED', 'DEFERRED')) AS dropped
      FROM fate GROUP BY 1`,
    prisma.$queryRaw<PulledBack[]>`
      SELECT
        CASE WHEN sd."jobSearchId" IS NULL THEN 'company' ELSE 'search' END AS kind,
        sd."eliminatedBy"::text AS pass,
        count(*) AS roles
      FROM "ShortlistDecision" sd
      JOIN "User" u ON u."id" = sd."userId"
      WHERE sd."agentVerdict" = 'PASS' AND sd."verdict" <> 'PASS' AND ${accounts}
      GROUP BY 1, 2 ORDER BY 1, 2`,
    // Each role by its latest decision: a held role is decided again by every
    // search that follows.
    prisma.$queryRaw<SearchRow[]>`
      WITH latest AS (
        SELECT DISTINCT ON (sd."jobInteractionId")
          sd."jobSearchId", sd."verdict"
        FROM "ShortlistDecision" sd
        WHERE sd."jobSearchId" IS NOT NULL
        ORDER BY sd."jobInteractionId", sd."decidedAt" DESC
      )
      SELECT js."createdAt" AS created_at, u."email", js."direction",
        js."liveCount" AS live, js."matchedCount" AS kept,
        (js."settledAt" IS NOT NULL) AS settled,
        (SELECT count(*) FROM latest l WHERE l."jobSearchId" = js."id" AND l."verdict" = 'PICK') AS picked,
        (SELECT count(*) FROM latest l WHERE l."jobSearchId" = js."id" AND l."verdict" = 'BORDERLINE') AS held,
        (SELECT count(*) FROM latest l WHERE l."jobSearchId" = js."id" AND l."verdict" = 'PASS') AS closed,
        (SELECT count(*) FROM "JobInteraction" ji WHERE ji."jobSearchId" = js."id") AS waiting
      FROM "JobSearch" js
      JOIN "User" u ON u."id" = js."userId"
      WHERE ${accounts}
      ORDER BY js."createdAt"`,
  ]);

  const countsOf = (kind: BoardKind) => counts.find((c) => c.kind === kind);
  const outcomesOf = (kind: BoardKind) => outcomes.find((o) => o.kind === kind);
  const n = (v: bigint | undefined) => String(Number(v ?? 0));

  console.log(
    `Shortlist decisions — ${userEmail ?? (withAdmins ? "every account" : "non-admin accounts")}\n`,
  );
  console.log(table("", (k) => KIND_LABEL[k]));
  console.log(table("boards settled", (k) => n(countsOf(k)?.boards)));
  console.log(table("decisions", (k) => n(countsOf(k)?.decisions)));
  console.log(table("picked", (k) => n(countsOf(k)?.picked), 2));
  console.log(table("held", (k) => n(countsOf(k)?.held), 2));
  console.log(table("closed", (k) => n(countsOf(k)?.closed), 2));

  console.log("\nHank's proposal against the mark that settled it");
  console.log(
    table("decisions with a proposal on file", (k) => n(countsOf(k)?.proposed)),
  );
  console.log(
    table("his picks kept", (k) =>
      share(countsOf(k)?.hank_picks_kept, countsOf(k)?.hank_picks),
    ),
  );
  console.log(
    table(
      "his picks held instead",
      (k) => share(countsOf(k)?.hank_picks_held, countsOf(k)?.hank_picks),
      2,
    ),
  );
  console.log(
    table(
      "his picks closed instead",
      (k) => share(countsOf(k)?.hank_picks_closed, countsOf(k)?.hank_picks),
      2,
    ),
  );
  console.log(
    table("picked over his hold or pass", (k) =>
      share(countsOf(k)?.hank_others_picked, countsOf(k)?.hank_others),
    ),
  );
  console.log(
    table("his passes pulled back", (k) => {
      const byPass = pulledBack
        .filter((p) => p.kind === k)
        .map((p) => `${Number(p.roles)} ${(p.pass ?? "?").toLowerCase()}`);
      return byPass.length ? byPass.join(", ") : "0";
    }),
  );

  console.log("\nWhat became of the picks (each role once)");
  console.log(table("picked", (k) => n(outcomesOf(k)?.picks)));
  console.log(
    table("application started", (k) =>
      share(outcomesOf(k)?.started, outcomesOf(k)?.picks),
    ),
  );
  console.log(
    table("applied", (k) =>
      share(outcomesOf(k)?.applied, outcomesOf(k)?.picks),
    ),
  );
  console.log(
    table("closed or set aside unapplied", (k) =>
      share(outcomesOf(k)?.dropped, outcomesOf(k)?.picks),
    ),
  );

  console.log("\nRole searches");
  if (searches.length === 0) {
    console.log("(none)");
    return;
  }
  // As wide as the longest address shown, so none runs into the count beside it.
  const accountWidth =
    Math.max(
      "account".length,
      ...searches.map((s) => (s.email ?? "-").length),
    ) + 2;
  console.log(
    pad("when", 12) +
      pad("account", accountWidth) +
      pad("open", 6) +
      pad("kept", 6) +
      pad("picked", 8) +
      pad("held", 6) +
      pad("closed", 8) +
      pad("waiting", 9) +
      "asked for",
  );
  for (const s of searches) {
    console.log(
      pad(s.created_at.toISOString().slice(0, 10), 12) +
        pad(s.email ?? "-", accountWidth) +
        pad(String(s.live), 6) +
        pad(String(s.kept), 6) +
        pad(s.settled ? n(s.picked) : "–", 8) +
        pad(s.settled ? n(s.held) : "–", 6) +
        pad(s.settled ? n(s.closed) : "–", 8) +
        pad(n(s.waiting), 9) +
        s.direction.replace(/\s+/g, " ").slice(0, 70),
    );
  }
  console.log(
    "\nopen = postings still listed · kept = survived the full read · waiting = still on the search's board (unsettled, or held)",
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
