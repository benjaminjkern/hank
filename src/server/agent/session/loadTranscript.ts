// Rebuild the Anthropic message array the model sees from persisted ChatMessage
// rows. This is where replay repair lives: orphaned tool_use/tool_result pairs,
// same-role coalescing, thinking-block normalization, and the provenance notes
// that tell Hank what the deterministic layer already put on screen.

import {
  isRetiredWidgetKind,
  renderWidgetText,
} from "@/client/components/Chat/widgets/registry";
import {
  snipCutoff,
  snipForReplay,
  type ToolCallRef,
} from "@/server/agent/session/snip";
import { buildProvenanceMessage } from "@/server/agent/session/uiProvenance";
import { prisma } from "@/server/db/prisma";
import type { Prisma } from "@/server/generated/prisma/client";
import { Role } from "@/server/generated/prisma/client";
import { listAttachmentsForMessages } from "@/server/platform/storage/attachments";
import { stripFocusRefTokens } from "@/shared/focusRefToken";
import { stripWidgetMarker } from "@/shared/widgetMarker";

import type Anthropic from "@anthropic-ai/sdk";

const STOPPED_REPLY_RESUME_NOTE =
  "[System note: your previous reply was cut off before it finished — the text " +
  "above is only the part that had streamed. If they're now asking you to " +
  "continue or pick up where you left off, resume from where that reply was cut " +
  "rather than starting over. Otherwise just handle their new message.]";

// Prefixed to a user row the run delivered between steps (POST /api/chat/queue):
// without it the message reads as a fresh request sitting after his tool
// results, and he either drops the work in hand or answers past it.
const QUEUED_MESSAGE_NOTE =
  "[System note: they sent this while you were still working on their " +
  "previous message, and it reached you between steps. Take it into account " +
  "now: if it changes what you're doing, change course; if not, acknowledge " +
  "it and carry on with what you were in the middle of.]";

// What leads the replay of a session whose first row isn't the user's. They
// opened the chat without typing, and what Hank was told then was never stored.
const UNSTORED_OPENING_STAND_IN =
  "(The user opened the chat without typing anything.)";

export async function loadSessionMessages(
  sessionId: string,
  opts: {
    // Replay as if everything so far were snipped — how runChat asks what a
    // size-triggered snip would leave before it commits to one.
    snipThroughLatest?: boolean;
    // The synthetic user turn Hank is in the middle of answering, which is
    // never stored. It leads the replay while the session holds no user row.
    unstoredOpening?: string;
  } = {},
): Promise<{ messages: Anthropic.MessageParam[]; endsAwaitingUser: boolean }> {
  const session = await prisma.chatSession.findUnique({
    where: { id: sessionId },
    select: {
      summarizedUpToMessageId: true,
      summary: true,
      snippedUpToMessageId: true,
    },
  });

  let createdAtFilter: Prisma.DateTimeFilter | undefined;
  if (session?.summarizedUpToMessageId) {
    const cutoff = await prisma.chatMessage.findUnique({
      where: { id: session.summarizedUpToMessageId },
      select: { createdAt: true },
    });
    if (cutoff) createdAtFilter = { gt: cutoff.createdAt };
  }
  // Whether compaction actually dropped pre-cutoff messages from this replay.
  // Only THEN do we re-inject the summary below (a summary with no truncation
  // would duplicate context that's still fully present).
  const truncated = createdAtFilter !== undefined;

  const rawRows = await prisma.chatMessage.findMany({
    where: {
      sessionId,
      ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
    },
    orderBy: { createdAt: "asc" },
  });

  // The replay must start with a user turn, so the first user/assistant
  // alternation is valid. What sits above the first Role.USER row depends on
  // whether compaction cut the head off.
  //
  // Cut off, those rows are orphans — a tool_result whose tool_use lives only
  // in the summary — and are skipped. runCompactSession tries to land cutoffs
  // on safe boundaries; this covers one that didn't.
  //
  // Not cut off, they are how the session began: it opened on something that
  // was never stored, and they are what Hank and the screen said first. They
  // stay, behind a user turn standing in for that opening. Skipping them would
  // hide Hank's own greeting from him on the next message.
  const opensUnstored =
    !truncated && rawRows.length > 0 && rawRows[0].role !== Role.USER;
  let startIdx = 0;
  while (
    !opensUnstored &&
    startIdx < rawRows.length &&
    rawRows[startIdx].role !== Role.USER
  ) {
    startIdx++;
  }
  const rows = rawRows.slice(startIdx);

  // Rows at or before this instant replay their long blocks as stubs (snip.ts).
  const snippedThrough = opts.snipThroughLatest
    ? (rawRows.at(-1)?.createdAt ?? null)
    : snipCutoff(rawRows, session?.snippedUpToMessageId ?? null);
  // Each tool call seen so far, so a snipped result can name what produced it.
  const toolCalls = new Map<string, ToolCallRef>();

  // Every user turn's document/image blocks — the newest included — are swapped
  // for a short `[attached: name]` placeholder. Hank's model can't take a file
  // block (DeepSeek 400s on a base64 document source), and doesn't need one: he
  // reads the `<attachments>` manifest and hands the id to a tool that loads the
  // file itself (`read_attachment` for its text, `attach_resume_to_profile` for
  // a résumé).
  const userMessageIds = rows
    .filter((r) => r.role === Role.USER)
    .map((r) => r.id);
  const attachmentRows = await listAttachmentsForMessages(userMessageIds);
  const filenameByMessage = new Map<string, string[]>();
  for (const a of attachmentRows) {
    if (!a.messageId) continue;
    const arr = filenameByMessage.get(a.messageId) ?? [];
    arr.push(a.fileName);
    filenameByMessage.set(a.messageId, arr);
  }

  const replayed: Anthropic.MessageParam[] = [];
  // Armed when the previous row was an assistant message the user cut off with
  // Stop. The partial (whatever streamed before the abort) is persisted as-is,
  // so the model would otherwise see an abruptly-truncated reply with no signal
  // it was interrupted. We inject a short model-facing note into the FOLLOWING
  // user turn (same side as the orphan-repair tool_results below) so Hank can
  // piece together that it was interrupted and offer to resume — there is no
  // first-class "continue" widget; this is the only resume affordance.
  let resumeNotePending = false;
  // True when the last content-bearing row was an ASSISTANT row with no tool_use
  // (a plain reply, or a re-roled status/widget provenance terminal). Tracked from
  // the ORIGINAL Prisma role, before provenance re-roling, so the terminal guard
  // below reads the raw rows rather than the re-roled history — see endsAwaitingUser.
  let tailIsAssistantNoTool = false;
  // The row before this one was a tool-result row, so a status-only row here is
  // what those tools showed while they ran.
  let afterToolResults = false;
  // The latest note built from such a row.
  let toolStatusNote: Anthropic.MessageParam | null = null;
  // Every run whose rows have appeared so far. A run opens with the user's own
  // message, so a USER row from a run already under way was sent mid-run and
  // delivered between steps — the one other way a user row is written.
  const runsUnderWay = new Set<string>();
  rows.forEach((r) => {
    const rawBlocks = r.content as unknown as Anthropic.ContentBlockParam[];
    const sentMidRun =
      r.role === Role.USER && r.runId !== null && runsUnderWay.has(r.runId);
    if (r.runId !== null) runsUnderWay.add(r.runId);
    const saidByTools = afterToolResults;
    afterToolResults = r.role === Role.TOOL;

    // Pipeline-internal blocks (status narration + widget payloads the
    // deterministic layer put on screen) are things the user SAW — the agent did
    // NOT write them. Render them as a provenance note in a non-assistant
    // channel (a role:"system" message) so the model reads them as a record, not
    // its own prose. See uiProvenance.ts.
    //
    // They routinely SHARE a row with the agent-channel text around them:
    // recordTranscript fills one row per contiguous run of streamed content, and
    // a run that narrates ("Looking up Box…") between saying things ("✓ Added
    // n8n.") holds both. So the row is SPLIT — pipeline blocks become the note,
    // the rest stays the assistant's — rather than tested for purity, which
    // silently dropped the narration half of every mixed row from Hank's
    // context. Splitting can't break the tool_use ↔ tool_result adjacency the
    // repair passes rely on: only a Hank turn writes tool_use blocks, and it
    // writes its own status lines and widgets as separate rows.
    const pipelineBlocks = rawBlocks.filter((b) =>
      PIPELINE_BLOCK_TYPES.has((b as { type?: string }).type ?? ""),
    );
    if (pipelineBlocks.length > 0) {
      const note = pipelineRowNoteText(pipelineBlocks);
      if (note) {
        const noteMessage = buildProvenanceMessage(note);
        replayed.push(noteMessage);
        if (
          saidByTools &&
          rawBlocks.every(
            (b) => (b as { type?: string }).type === "pipeline_status",
          )
        ) {
          // Part of the turn that called those tools, which still has their
          // results to answer: not a terminal. (A tool can say a status line
          // and nothing else, so a widget here is a procedure's.)
          toolStatusNote = noteMessage;
        } else {
          // A provenance note is an ASSISTANT row with no tool_use, so it reads
          // as a terminal — nothing for the agent to respond to.
          tailIsAssistantNoTool = true;
        }
      }
      if (pipelineBlocks.length === rawBlocks.length) {
        // Recompute like every other row; a pipeline row is never a stopped
        // human reply, so this resets a pending note.
        resumeNotePending =
          r.role === Role.ASSISTANT && r.stoppedByUser === true;
        return;
      }
    }

    if (r.role === Role.ASSISTANT) {
      for (const b of rawBlocks) {
        if (b.type === "tool_use") {
          toolCalls.set(b.id, { name: b.name, input: b.input });
        }
      }
    }
    const snipsHere =
      r.role !== Role.ASSISTANT &&
      snippedThrough !== null &&
      r.createdAt <= snippedThrough;

    // What's left is the agent's own channel. Filtered into a fresh array, so
    // the resume-note unshift below doesn't mutate the source. Each block keeps
    // its index in the stored row: that's what a snip id points at.
    const blocks = rawBlocks
      .map((b, blockIndex) => ({ b, blockIndex }))
      .filter(
        ({ b }) =>
          !PIPELINE_BLOCK_TYPES.has((b as { type?: string }).type ?? ""),
      )
      .map(({ b, blockIndex }) => {
        const block = replayBlock(b, r.role);
        if (!snipsHere) return block;
        return snipForReplay(block, {
          messageId: r.id,
          blockIndex,
          toolCall:
            block.type === "tool_result"
              ? toolCalls.get(block.tool_use_id)
              : undefined,
        });
      });
    if (blocks.length === 0) return;
    if (sentMidRun) {
      blocks.unshift({ type: "text", text: QUEUED_MESSAGE_NOTE });
    }
    // A user turn following a stopped reply gets the interruption note prefixed.
    if (resumeNotePending && r.role === Role.USER) {
      blocks.unshift({ type: "text", text: STOPPED_REPLY_RESUME_NOTE });
    }
    resumeNotePending = r.role === Role.ASSISTANT && r.stoppedByUser === true;
    tailIsAssistantNoTool =
      r.role === Role.ASSISTANT && !blocks.some((b) => b.type === "tool_use");
    if (r.role === Role.USER) {
      const filenames = filenameByMessage.get(r.id) ?? [];
      let nameIdx = 0;
      const stripped = blocks.map((b) => {
        if (b.type === "document" || b.type === "image") {
          const name = filenames[nameIdx++] ?? "file";
          return {
            type: "text",
            text: `[attached: ${name}]`,
          } as Anthropic.ContentBlockParam;
        }
        return b;
      });
      replayed.push({ role: anthropicRole(r.role), content: stripped });
      return;
    }
    replayed.push({ role: anthropicRole(r.role), content: blocks });
  });

  // A tools' status note at the very end means the turn that called them is
  // still under way, and its next request has to end on their results. The note
  // is left out of this replay; it is back, in place, once anything follows it.
  if (toolStatusNote !== null && replayed.at(-1) === toolStatusNote) {
    replayed.pop();
  }

  // Compaction re-injection: when pre-cutoff messages were dropped from this
  // replay, prepend the summary compaction wrote so Hank keeps continuity across
  // the condensed span. Without this the ENTIRE pre-cutoff transcript AND its
  // summary were invisible to the model — the single biggest "no trace" gap
  // (runCompactSession writes ChatSession.summary, but nothing read it back into
  // context). Rendered in the same non-assistant provenance channel as pipeline
  // notes so it reads as an operator record, not the model's own prose. Unshifted
  // BEFORE the transform passes so coalesceSameRole folds it into the first user
  // turn (Anthropic <system-reminder>) or leaves it as a leading system message
  // (DeepSeek).
  const summaryText = session?.summary?.trim();
  if (truncated && summaryText) {
    replayed.unshift(
      buildProvenanceMessage(
        `Earlier in this conversation (condensed to save space) — recap of everything before the messages that follow:\n\n${summaryText}`,
      ),
    );
  }
  if (opensUnstored) {
    const noUserRowYet = rawRows.every((r) => r.role !== Role.USER);
    replayed.unshift({
      role: "user",
      content: [
        {
          type: "text",
          text:
            (noUserRowYet ? opts.unstoredOpening : undefined) ??
            UNSTORED_OPENING_STAND_IN,
        },
      ],
    });
  }

  // Coalesce before the orphan-repair passes: re-roled provenance / status rows can
  // leave adjacent same-role messages, which the API rejects. Merging runs of one
  // role into a single message is a safe, structure-preserving transform — it never
  // changes the turn SEQUENCE, so the tool_use ↔ tool_result adjacency the repair
  // passes rely on is untouched (provenance notes never land between a tool_use and
  // its result — pipeline rows are persisted at flow boundaries / after tool
  // results, never mid-tool-loop).
  const messages = normalizeThinkingForReplay(
    repairOrphanToolUses(stripOrphanToolResults(coalesceSameRole(replayed))),
  );

  // Should the caller stop instead of invoking the agent? Yes when the last thing in
  // history is a completed assistant/UI turn with nothing new to respond to:
  //   - the last content-bearing row was an ASSISTANT row with no tool_use (a plain
  //     reply, or a re-roled status/widget provenance terminal — though not the
  //     status line a tool said while it ran, which is part of a turn), OR
  //   - the post-repair history still ends on an assistant message (an invalid
  //     prefill — belt-and-suspenders for the orphan-strip self-heal edge).
  // A trailing tool_use (crashed mid-loop) is NOT terminal — repairOrphanToolUses
  // appends a synthetic result and the agent runs to recover. Computed from raw
  // rows so it's provider-proof (it never inspects the re-roled provenance role),
  // and it matches the prior historyEndsWithAssistant semantics.
  const endsAwaitingUser =
    tailIsAssistantNoTool ||
    messages[messages.length - 1]?.role === "assistant";

  return { messages, endsAwaitingUser };
}

// One stored block on the agent's own channel, in the form the model is sent.
function replayBlock(
  b: Anthropic.ContentBlockParam,
  role: Role,
): Anthropic.ContentBlockParam {
  // Board-edit relays persist structured (chip data for the client) with
  // the model prose pre-rendered at write time — swap to a plain text
  // block so an unknown type never reaches the API.
  if ((b as { type?: string }).type === "panel_edits") {
    return {
      type: "text",
      text: (b as { text?: string }).text ?? "",
    } as Anthropic.ContentBlockParam;
  }
  // Text blocks lose the markup neither side may learn to emit, in both
  // directions: a user's widget submission is stored with its hidden
  // marker (the model gets only the label they saw themselves clicking),
  // and a deterministic-layer line on the assistant channel can carry a
  // <focus-ref/> chip (the model gets its bare label — same rule as the
  // pipeline_status provenance above, which is where the OTHER half of
  // these chips live).
  if ((b as { type?: string }).type === "text") {
    const text = (b as { text?: string }).text ?? "";
    return {
      type: "text",
      text:
        role === Role.USER
          ? stripWidgetMarker(text)
          : stripFocusRefTokens(text),
    } as Anthropic.ContentBlockParam;
  }
  return b;
}

// What the next fresh turn's history costs, in characters of the messages
// array the model is sent: thinking stripped, widgets rendered to their notes,
// snipped blocks as their stubs, the compaction recap included. The one
// measure of how long a conversation has got, so the size-triggered snip and
// the long-stretch wrap answer to what the model actually reads.
export async function replayedTranscriptChars(
  sessionId: string,
  opts: { snipThroughLatest?: boolean } = {},
): Promise<number> {
  const { messages } = await loadSessionMessages(sessionId, opts);
  return JSON.stringify(messages).length;
}

// The main agent now runs with extended thinking on (agentRunner.ts), so
// assistant turns carry `thinking` blocks. When thinking is enabled the API
// requires that the assistant turn whose tool call is being continued — the one
// immediately before the trailing `tool_result` message — START with its
// thinking block(s), signatures intact. Every OTHER assistant turn's thinking is
// not needed on the next request (and a stale cross-turn signature is a needless
// risk), so we strip it. Net effect:
//   - History ending on a tool_result (mid tool-loop): keep thinking-first on the
//     single preceding assistant turn (coalesceSameRole can prepend a converted
//     pipeline-status text block ahead of it, so we re-front it), strip the rest.
//   - History ending on a plain user message (a fresh turn): strip ALL thinking.
// Pre-thinking history has no thinking blocks, so this is a no-op there.
function normalizeThinkingForReplay(
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const isThinking = (b: Anthropic.ContentBlockParam) =>
    b.type === "thinking" || b.type === "redacted_thinking";
  const last = messages[messages.length - 1];
  const lastIsToolResult =
    !!last &&
    last.role === "user" &&
    Array.isArray(last.content) &&
    last.content.some((b) => b.type === "tool_result");
  // The active continuation is the assistant turn right before that tool_result.
  const keepIdx = lastIsToolResult ? messages.length - 2 : -1;
  const mapped = messages.flatMap((m, i) => {
    if (m.role !== "assistant" || !Array.isArray(m.content)) return [m];
    const blocks = m.content;
    const thinking = blocks.filter(isThinking);
    if (thinking.length === 0) return [m];
    const rest = blocks.filter((b) => !isThinking(b));
    if (i === keepIdx && rest.some((b) => b.type === "tool_use")) {
      return [{ role: m.role, content: [...thinking, ...rest] }];
    }
    // A thinking-ONLY assistant turn (no text, no tool_use — the DeepSeek
    // failure mode where the model "responds" with reasoning only) strips down
    // to an empty content array here. Anthropic rejects empty content on the
    // next request, which permanently BRICKS the session: every subsequent user
    // message re-sends the same invalid history and 400s before the agent runs.
    // Drop the now-empty turn entirely (the user saw nothing for it anyway);
    // coalesceSameRole below re-merges any neighbors this leaves adjacent.
    if (rest.length === 0) return [];
    return [{ role: m.role, content: rest }];
  });
  // Re-coalesce: dropping an empty assistant turn between two user messages
  // (the upstream call site coalesces BEFORE this pass) would otherwise strand
  // consecutive same-role messages, which the API also rejects.
  return coalesceSameRole(mapped);
}

// UI-only content blocks the deterministic pipeline persists into
// ChatMessage.content (status narration, widget payloads, a failed run's error).
// Anthropic rejects the raw block types, and the user SAW these on screen (the one
// exception is pipeline_activity), so on replay we render them to
// a plain-text note the model reads for grounding — Hank needs to remember what it
// showed (a shortlist it rendered, a picker it surfaced) when the user types free
// text about it instead of clicking. pipelineRowNoteText builds that note text;
// buildProvenanceMessage (uiProvenance.ts) wraps it in a non-assistant channel (a
// role:"system" message). Widget text goes through the shared renderWidgetText so
// the model's grounding matches what the QA persona-simulator perceives. Keep the
// *segment* converter in src/server/views/chatTranscript.ts (the UI render path) in sync
// structurally.
//
// PROVENANCE: pipeline rows are ASSISTANT rows, so a note left in the assistant
// channel reads to the model as its own prior prose and gets imitated — it
// confabulates a fake on-screen role list. Emitting it as a role:"system"
// message is what keeps it off that channel; an assistant-authored stage
// direction ("[Shown to the user …]") is not a substitute, whatever it's tagged.
// The block types Anthropic would reject — every one of them goes through
// pipelineRowNoteText instead. One list, because the two halves of the split
// (what becomes the note; what stays on the agent channel) drifting apart would
// either lose a block or send an unknown type straight to the API.
const PIPELINE_BLOCK_TYPES = new Set([
  "pipeline_status",
  "pipeline_widget",
  "pipeline_activity",
  "run_error",
]);

type PipelineUiBlock = {
  type?: string;
  text?: string;
  detail?: string;
  kind?: string;
  payload?: unknown;
};
// Human-readable "shown to the user" record for a pipeline row's block(s). Returns
// null when nothing renders (unknown widget kind / malformed payload / empty status)
// so the row is dropped rather than emitting an empty note.
function pipelineRowNoteText(blocks: PipelineUiBlock[]): string | null {
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.type === "pipeline_status") {
      // Strip <focus-ref/> markup to its bare label — the model must see
      // "Pulled up Stripe", never the raw token (never learn to imitate it).
      const text = stripFocusRefTokens(
        typeof b.text === "string" ? b.text.trim() : "",
      );
      if (text) parts.push(`Shown to the user: ${text}`);
    } else if (b.type === "pipeline_widget") {
      const kind = b.kind ?? "";
      const rendered = renderWidgetText(kind, b.payload);
      if (rendered)
        parts.push(`Shown to the user (interactive widget):\n${rendered}`);
      else if (isRetiredWidgetKind(kind))
        parts.push(
          "Shown to the user: a question from an older version of the app, which can no longer be answered by clicking — if it's still relevant, they'll say so in chat.",
        );
    } else if (b.type === "pipeline_activity") {
      // Deterministic bookkeeping the pipeline did between turns that was NOT
      // shown to the user (memory consolidation, history compaction, etc.).
      // Relayed so Hank is aware of it rather than finding state silently
      // changed — but framed as internal, so he never narrates it to the user.
      const text = typeof b.text === "string" ? b.text.trim() : "";
      if (text)
        parts.push(
          `Between turns (automatic bookkeeping — the user did NOT see this, so don't mention it to them): ${text}`,
        );
    } else if (b.type === "run_error") {
      // The run failed outright and the user is looking at an error row. Hank
      // sees the raw detail so he can say what didn't happen and offer to retry
      // — but it's operator text, so the framing tells him not to quote it.
      const detail = typeof b.detail === "string" ? b.detail.trim() : "";
      if (detail)
        parts.push(
          `That attempt FAILED partway through and the user is looking at an error notice. Nothing after this point ran, and any work it was in the middle of did not save. Offer to try again; describe the failure in your own plain words and never quote this text: ${detail}`,
        );
    }
  }
  return parts.length > 0 ? parts.join("\n\n") : null;
}

// Merge consecutive messages that share a role into one message (concatenating
// their content arrays). Anthropic requires strict user/assistant alternation;
// converting pipeline UI blocks to text can produce back-to-back assistant
// messages (e.g. an assistant reply followed by a standalone widget row).
// Copies content arrays so the source messages aren't mutated.
function coalesceSameRole(
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  for (const m of messages) {
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.role === m.role &&
      Array.isArray(prev.content) &&
      Array.isArray(m.content)
    ) {
      prev.content = [...prev.content, ...m.content];
    } else {
      out.push({
        role: m.role,
        content: Array.isArray(m.content) ? [...m.content] : m.content,
      });
    }
  }
  return out;
}

// Anthropic requires every `tool_result` block to reference a `tool_use` in the
// immediately-preceding assistant message. The orphan-tool-USE repair below
// slugs the common case (assistant called a tool, the pipeline runner crashed
// before persisting the result). The inverse — a stored tool_result with NO
// preceding tool_use — only arises from interleaved concurrent runs on one
// session, which runUserMessage's ALREADY_STREAMING guard now refuses; the
// repair stays for sessions whose history already holds such a row, since they
// would otherwise fail to replay forever. Sanitizes the model's view only — the
// full row is preserved in the DB for audit.
function stripOrphanToolResults(
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  for (const m of messages) {
    if (m.role !== "user" || !Array.isArray(m.content)) {
      out.push(m);
      continue;
    }
    const blocks = m.content;
    if (!blocks.some((b) => b.type === "tool_result")) {
      out.push(m);
      continue;
    }
    const prev = out[out.length - 1];
    const validIds = new Set<string>();
    if (prev?.role === "assistant" && Array.isArray(prev.content)) {
      for (const b of prev.content) {
        if (b.type === "tool_use") validIds.add(b.id);
      }
    }
    const kept = blocks.filter(
      (b) => b.type !== "tool_result" || validIds.has(b.tool_use_id),
    );
    if (kept.length === blocks.length) {
      out.push(m);
      continue;
    }
    if (kept.length === 0) {
      // Whole row was orphan tool_results — drop it; the preceding assistant
      // message stands alone and the next message follows it directly.
      continue;
    }
    out.push({ ...m, content: kept });
  }
  return out;
}

// Anthropic requires every `tool_use` block in an assistant message to be
// paired with a `tool_result` block in the immediately-following user message.
// If the agent loop crashes (or a tool gets renamed/removed) between persisting
// the assistant message and persisting the tool result, replay will 400 the
// API. We defensively inject synthetic tool_result blocks for any orphans so
// the conversation can continue. Marked is_error=true so the model knows the
// call failed and doesn't double-act on it.
function repairOrphanToolUses(
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const repaired: Anthropic.MessageParam[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    repaired.push(m);
    if (m.role !== "assistant" || !Array.isArray(m.content)) continue;

    const toolUseIds: string[] = [];
    for (const b of m.content) {
      if (b.type === "tool_use") toolUseIds.push(b.id);
    }
    if (toolUseIds.length === 0) continue;

    const next = messages[i + 1];
    const covered = new Set<string>();
    if (next?.role === "user" && Array.isArray(next.content)) {
      for (const b of next.content) {
        if (b.type === "tool_result") covered.add(b.tool_use_id);
      }
    }
    const missing = toolUseIds.filter((id) => !covered.has(id));
    if (missing.length === 0) continue;

    const synthetic: Anthropic.ToolResultBlockParam[] = missing.map((id) => ({
      type: "tool_result",
      tool_use_id: id,
      content:
        "(tool call was abandoned — no result was persisted; treat as failed)",
      is_error: true,
    }));

    if (next?.role === "user" && Array.isArray(next.content)) {
      // Merge synthetic results into the next user message. Skip the original
      // next-message iteration so it isn't double-pushed.
      repaired.push({
        ...next,
        content: [...synthetic, ...next.content],
      });
      i++;
    } else {
      // No following user message (or it's a tool/assistant row) — inject a
      // synthetic user message carrying just the missing results.
      repaired.push({ role: "user", content: synthetic });
    }
  }
  return repaired;
}

function anthropicRole(role: Role): "user" | "assistant" {
  // Tool results are conveyed as user-role messages with tool_result blocks per
  // the Anthropic API. We store them with role=TOOL for our own clarity but
  // map back to "user" when replaying for the model.
  if (role === Role.ASSISTANT) return "assistant";
  return "user";
}
