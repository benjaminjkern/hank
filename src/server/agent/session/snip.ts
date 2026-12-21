// Snipping: a long block from earlier in the conversation (a tool's result, or
// a long message the user sent) replays as a short stub that names it, says how
// big it was, sums it up, and gives the id `read_snipped` takes to get it back.
// Only the model's view changes. The persisted row keeps the full text, and the
// client, the audits, memory consolidation and the run inspector all read that.
//
// The summary is written ahead of time, at the end of the message the block
// arrived in (procedures/registry/writeSnipSummaries.ts), and stored on the row
// in ChatMessage.snipSummaries, so a stub never changes once it's replayed. A
// block whose summary hasn't been written yet (the call failed, or the run was
// stopped before it ran) replays its opening instead, until the next message's
// pass writes it.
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

import { replayWindowFilter } from "@/server/agent/session/replayWindow";
import { bulkUpdate } from "@/server/db/bulkUpdate";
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

const TOOL_INPUT_SHOWN_CHARS = 120;
// How much of a block replays when it has no summary yet.
const TOOL_RESULT_OPENING_CHARS = 200;
const USER_MESSAGE_KEPT_CHARS = 400;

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
  where: {
    messageId: string;
    blockIndex: number;
    toolCall?: ToolCallRef;
    // The block's stored summary, when it has one (snipSummaryAt).
    summary?: string;
  },
): Anthropic.ContentBlockParam {
  const fetch = `Call read_snipped with snip "${where.messageId}:${where.blockIndex}" for the full text.`;
  if (block.type === "text") {
    if (block.text.length < SNIP_MIN_CHARS) return block;
    const size = count(block.text.length);
    return {
      type: "text",
      text: where.summary
        ? `[Snipped to save space: a message of ${size} characters. In short: ${where.summary} ${fetch}]`
        : `${block.text.slice(0, USER_MESSAGE_KEPT_CHARS)}…\n[Snipped to save space: the rest of this message, ${size} characters in all. ${fetch}]`,
    };
  }
  if (block.type === "tool_result") {
    const text = toolResultText(block.content);
    if (text === null || text.length < SNIP_MIN_CHARS) return block;
    const what = `what ${describeToolCall(where.toolCall)} returned here, ${count(text.length)} characters`;
    if (where.summary) {
      return {
        ...block,
        content: `[Snipped to save space: ${what}. In short: ${where.summary} ${fetch}]`,
      };
    }
    const opening = truncate(
      text.replace(/\s+/g, " ").trim(),
      TOOL_RESULT_OPENING_CHARS,
    );
    return {
      ...block,
      content: `[Snipped to save space: ${what}, opening with "${opening}". ${fetch}]`,
    };
  }
  return block;
}

// The tool call as a stub names it: its name and the start of its input.
export function describeToolCall(toolCall: ToolCallRef | undefined): string {
  if (!toolCall) return "a tool";
  return `${toolCall.name} ${truncate(JSON.stringify(toolCall.input) ?? "", TOOL_INPUT_SHOWN_CHARS)}`;
}

// The summary stored for one block of a row (its ChatMessage.snipSummaries).
export function snipSummaryAt(
  snipSummaries: unknown,
  blockIndex: number,
): string | undefined {
  if (!isRecord(snipSummaries)) return undefined;
  const summary = snipSummaries[String(blockIndex)];
  return typeof summary === "string" && summary ? summary : undefined;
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
  return storedBlockText(row.content[blockIndex]);
}

// The text a stored block of a USER or TOOL row replays as, before any snipping:
// a tool result's text, the user's words, or a board-edit relay (which replays
// as text too, so it's snippable like them). Null for anything else.
function storedBlockText(block: unknown): string | null {
  if (!isRecord(block)) return null;
  if (block.type === "tool_result") {
    return toolResultText(
      block.content as Anthropic.ToolResultBlockParam["content"],
    );
  }
  if (
    (block.type === "text" || block.type === "panel_edits") &&
    typeof block.text === "string"
  ) {
    return stripWidgetMarker(block.text);
  }
  return null;
}

// A long block in a session's replay, which will replay as a stub once it falls
// behind the snip line.
export type LongBlock = {
  messageId: string;
  blockIndex: number;
  text: string;
  source: LongBlockSource;
};

// Where a long block came from: a tool's result (and the call that produced it,
// unless compaction has dropped the row it was in), or a message the user sent.
export type LongBlockSource =
  { kind: "tool"; toolCall?: ToolCallRef } | { kind: "user" };

// Every long block in the session's replay that has no summary yet, oldest
// first. The replay, not the whole session: rows compaction has dropped are
// never sent again, so a summary of one would never be read.
export async function loadLongBlocksWithoutSummary(
  sessionId: string,
): Promise<LongBlock[]> {
  const session = await prisma.chatSession.findUnique({
    where: { id: sessionId },
    select: { summarizedUpToMessageId: true },
  });
  const createdAtFilter = await replayWindowFilter(
    session?.summarizedUpToMessageId,
  );
  const rows = await prisma.chatMessage.findMany({
    where: {
      sessionId,
      ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, role: true, content: true, snipSummaries: true },
  });
  const toolCalls = new Map<string, ToolCallRef>();
  const blocks: LongBlock[] = [];
  for (const row of rows) {
    if (!Array.isArray(row.content)) continue;
    if (row.role === Role.ASSISTANT) {
      for (const b of row.content) {
        if (
          isRecord(b) &&
          b.type === "tool_use" &&
          typeof b.id === "string" &&
          typeof b.name === "string"
        ) {
          toolCalls.set(b.id, { name: b.name, input: b.input });
        }
      }
      continue;
    }
    row.content.forEach((b, blockIndex) => {
      const text = storedBlockText(b);
      if (text === null || text.length < SNIP_MIN_CHARS) return;
      if (snipSummaryAt(row.snipSummaries, blockIndex)) return;
      const toolCall =
        isRecord(b) && typeof b.tool_use_id === "string"
          ? toolCalls.get(b.tool_use_id)
          : undefined;
      blocks.push({
        messageId: row.id,
        blockIndex,
        text,
        source:
          isRecord(b) && b.type === "tool_result"
            ? { kind: "tool", ...(toolCall ? { toolCall } : {}) }
            : { kind: "user" },
      });
    });
  }
  return blocks;
}

export type SnipSummary = {
  messageId: string;
  blockIndex: number;
  summary: string;
};

// Stores summaries on their rows, in one statement however many rows they span.
// Merged into what each row already has, so a row's other blocks keep theirs.
export async function saveSnipSummaries(
  summaries: SnipSummary[],
): Promise<void> {
  if (summaries.length === 0) return;
  const messageIds = [...new Set(summaries.map((s) => s.messageId))];
  const rows = await prisma.chatMessage.findMany({
    where: { id: { in: messageIds } },
    select: { id: true, snipSummaries: true },
  });
  const merged = new Map<string, Record<string, string>>(
    rows.map((r) => [
      r.id,
      Object.fromEntries(
        Object.entries(isRecord(r.snipSummaries) ? r.snipSummaries : {}).filter(
          (e): e is [string, string] => typeof e[1] === "string",
        ),
      ),
    ]),
  );
  for (const s of summaries) {
    // A row deleted since its blocks were loaded just doesn't get one.
    const row = merged.get(s.messageId);
    if (row) row[String(s.blockIndex)] = s.summary;
  }
  await bulkUpdate(
    "ChatMessage",
    "id",
    [...merged].map(([key, snipSummaries]) => ({
      key,
      patch: { snipSummaries },
    })),
  );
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
