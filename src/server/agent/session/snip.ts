// Snipping: a long block from earlier in the conversation (a tool's result, or
// a long message the user sent) replays as a short stub that names it, says how
// big it was, and gives the id `read_snipped` takes to get it back. Only the
// model's view changes. The persisted row keeps the full text, and the client,
// the audits, memory consolidation and the run inspector all read that.
//
// The delicate part is WHEN a block gets snipped, because the replay is a cached
// prefix: the first stub to appear re-bills everything after it at the full
// input price. So the line only moves forward, and only when moving it is free
// or necessary:
//   - The cache has gone cold anyway. Once the gap between two rows is past
//     CACHE_COLD_AFTER_MS, everything before the gap is snippable, because that
//     replay re-bills it regardless. Derived from the rows' timestamps, so
//     nothing is stored.
//   - The replay has grown long. runChat measures it after each message and
//     stores the line in ChatSession.snippedUpToMessageId. Storing it is what
//     keeps the stubs in place after they've made the replay short again.
// Neither line can fall inside the run under way: the gap line sits before the
// row that opened it, and the stored line is only written once a run has ended.

import { prisma } from "@/server/db/prisma";
import { Role } from "@/server/generated/prisma/client";
import { count } from "@/shared/utils/format";
import { isRecord } from "@/shared/utils/guards";
import { truncate } from "@/shared/utils/text";
import { stripWidgetMarker } from "@/shared/widgetMarker";

import type Anthropic from "@anthropic-ai/sdk";

// A block shorter than this replays as-is, so routine tool results and ordinary
// messages are never stubbed. Job postings, memory notes, drafts and pastes
// typically run longer.
const SNIP_MIN_CHARS = 3_000;

// DeepSeek drops a cached prefix "usually within a few hours to a few days"
// (their context-caching docs, as of 2026-12) and doesn't publish a TTL. In our
// own TokenUsage rows (as of 2026-12-18), the cached prefix a new message
// still hits shrinks from ~9k tokens after a 1–10 minute gap to ~4.6k after an
// hour. An hour is where a snip stops costing anything worth keeping.
const CACHE_COLD_AFTER_MS = 60 * 60_000;

const TOOL_RESULT_OPENING_CHARS = 200;
const USER_MESSAGE_KEPT_CHARS = 400;
const TOOL_INPUT_SHOWN_CHARS = 120;

type TimedRow = { id: string; createdAt: Date };

// The instant up to which (inclusive) rows replay snipped, or null for none.
// `rows` are the replay's rows in createdAt order. A stored line that isn't
// among them predates the compaction cutoff, so every row here is newer than it.
export function snipCutoff(
  rows: TimedRow[],
  snippedUpToMessageId: string | null,
): Date | null {
  let cutoff =
    rows.find((r) => r.id === snippedUpToMessageId)?.createdAt ?? null;
  for (let i = rows.length - 1; i > 0; i--) {
    const gap = rows[i].createdAt.getTime() - rows[i - 1].createdAt.getTime();
    if (gap > CACHE_COLD_AFTER_MS) {
      const gapCutoff = rows[i - 1].createdAt;
      if (!cutoff || gapCutoff > cutoff) cutoff = gapCutoff;
      break;
    }
  }
  return cutoff;
}

// The tool call a tool_result answers, for naming it in the stub.
export type ToolCallRef = { name: string; input: unknown };

// One block of a USER or TOOL row, in its replay form, swapped for its stub when
// it's long enough. An assistant's blocks are never passed here: what Hank said
// and the inputs he sent stay whole.
export function snipForReplay(
  block: Anthropic.ContentBlockParam,
  where: { messageId: string; blockIndex: number; toolCall?: ToolCallRef },
): Anthropic.ContentBlockParam {
  const snip = `${where.messageId}:${where.blockIndex}`;
  if (block.type === "text") {
    if (block.text.length < SNIP_MIN_CHARS) return block;
    return {
      type: "text",
      text: `${block.text.slice(0, USER_MESSAGE_KEPT_CHARS)}…\n[Snipped to save space: the rest of this message, ${count(block.text.length)} characters in all. Call read_snipped with snip "${snip}" for the full text.]`,
    };
  }
  if (block.type === "tool_result") {
    const text = toolResultText(block.content);
    if (text === null || text.length < SNIP_MIN_CHARS) return block;
    const call = where.toolCall
      ? `what ${where.toolCall.name} ${truncate(JSON.stringify(where.toolCall.input) ?? "", TOOL_INPUT_SHOWN_CHARS)} returned here`
      : "what a tool returned here";
    const opening = truncate(
      text.replace(/\s+/g, " ").trim(),
      TOOL_RESULT_OPENING_CHARS,
    );
    return {
      ...block,
      content: `[Snipped to save space: ${call}, ${count(text.length)} characters, opening with "${opening}". Call read_snipped with snip "${snip}" for the full text.]`,
    };
  }
  return block;
}

// The full text behind a stub, read off the persisted row, exactly as it first
// arrived. Scoped to the session, so an id from any other conversation misses.
export async function readSnippedText(
  sessionId: string,
  snip: string,
): Promise<string | null> {
  const sep = snip.lastIndexOf(":");
  const messageId = snip.slice(0, sep);
  const blockIndex = Number(snip.slice(sep + 1));
  if (sep <= 0 || !Number.isInteger(blockIndex) || blockIndex < 0) return null;
  const row = await prisma.chatMessage.findFirst({
    where: { id: messageId, sessionId },
    select: { role: true, content: true },
  });
  if (!row || row.role === Role.ASSISTANT || !Array.isArray(row.content)) {
    return null;
  }
  const block: unknown = row.content[blockIndex];
  if (!isRecord(block)) return null;
  if (block.type === "tool_result") {
    return toolResultText(
      block.content as Anthropic.ToolResultBlockParam["content"],
    );
  }
  // A board-edit relay replays as text too (loadTranscript), so it's
  // snippable like the user's own words.
  if (
    (block.type === "text" || block.type === "panel_edits") &&
    typeof block.text === "string"
  ) {
    return stripWidgetMarker(block.text);
  }
  return null;
}

// Moves the stored line to the session's newest row, so everything said so far
// replays snipped from the next turn on. Only ever forward: the newest row is
// never older than the one last marked.
export async function snipUpToLatestMessage(sessionId: string): Promise<void> {
  const latest = await prisma.chatMessage.findFirst({
    where: { sessionId },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (!latest) return;
  await prisma.chatSession.update({
    where: { id: sessionId },
    data: { snippedUpToMessageId: latest.id },
  });
}

// A tool result's text, or null when it carries anything but text (an image),
// which is left whole.
function toolResultText(
  content: Anthropic.ToolResultBlockParam["content"],
): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const part of content) {
    if (part.type !== "text") return null;
    parts.push(part.text);
  }
  return parts.join("\n");
}
