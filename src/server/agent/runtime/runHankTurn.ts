// One Hank turn, end to end: resolve the key, load the transcript, stream the
// completion + dispatch its tools (runAgentTurn), persist everything that came
// back, meter it.
//
// It knows WHO the agent is (agent/hank/ — the model, the tool list, the handoff
// rule) and nothing about what he's talking about. The caller supplies the
// prompt as a BUILDER rather than a string, because what belongs in it can
// depend on the loaded transcript: this hands back the transcript fact
// (assistantHasSpoken) and the caller decides what it means. Deciding whether
// this turn runs the profile-intake body, which companies are switchable, or
// what gaps to open on is domain work and lives with the domain
// (procedures/registry/chat/hankTurns.ts). Same for the outcome — this returns
// each tool's raw result and what was queued, and lets the caller decide.

import {
  HANK_MAX_TOKENS,
  HANK_MODEL,
  HANK_REASONING,
  hankTools,
  type HankSystemPrompt,
} from "@/server/agent/hank";
import {
  appendAssistantMessage,
  appendToolResultMessage,
  loadSessionMessages,
} from "@/server/agent/session";
import type { Entry, Say } from "@/server/contracts";
import {
  runAgentTurn,
  type DispatchedTool,
} from "@/server/platform/agent/runAgentTurn";
import { applyHistoryCacheMarker } from "@/server/platform/agent/streamingCore";
import { systemMessage } from "@/server/platform/agent/systemMessage";
import { resolveLlmClient } from "@/server/platform/llm/resolveClient";
import type { RunContext } from "@/server/platform/runContext";
import { captureTurn } from "@/server/platform/runs/captureTurn";
import { recordUsage } from "@/server/platform/runs/usage";
import type { ToolResult } from "@/server/tools/lib/types";
import type { UiEvent } from "@/shared/chatStream";
import type { WidgetKind } from "@/shared/widgetKinds";

import type Anthropic from "@anthropic-ai/sdk";

// What this turn's transcript looks like, handed to the prompt builder. It's a
// transcript fact, not a product one — what to DO with it (Hank's "continuing"
// banner) is the caller's call.
export type TranscriptInfo = {
  // Some assistant turn in the loaded history carries text, i.e. the user has
  // already been said something to. A turn that only called tools hasn't
  // spoken, so the reply it leads to can still be the first one.
  assistantHasSpoken: boolean;
};

export type HankTurnArgs = RunContext & {
  sessionId: string;
  say: Say;
  // Called once the transcript is loaded, since what belongs in the prompt can
  // depend on it. Returns the whole HankSystemPrompt (not just `.full`) because
  // captureTurn stores its static hash + volatile sections.
  buildSystem: (
    info: TranscriptInfo,
  ) => HankSystemPrompt | Promise<HankSystemPrompt>;
  // Which agent turn this is within the message, for the persisted rows.
  turnIndex: number;
  // The instruction this step opens on, placed at the end of the history as
  // the user turn Hank answers. Set it ONLY when the turn is supposed to open on
  // something other than the user's own words: a cold start (the API rejects a
  // message list that's empty or ends on an assistant turn), a click whose
  // label alone doesn't say what to do, a procedure handing back to him. Never
  // persisted, so it never shows up in chat history. Supplying it also bypasses
  // the endsAwaitingUser bail below — there IS nothing for the user to have
  // answered, which is the point.
  openingNudge?: string;
  // That same nudge on the step's LATER turns, where there is nothing to append:
  // the history already ends on the tool results Hank is answering. It matters
  // only on a cold start, where it is the one user turn the session has — see
  // loadSessionMessages.
  unstoredOpening?: string;
};

export type HankTurnResult = {
  agentCalledTool: boolean;
  // He said something to the user this turn, rather than only calling tools.
  spoke: boolean;
  // What a handoff tool queued this turn (only from one that didn't fail). Set
  // means Hank handed off, so his loop stops and the caller runs it.
  queued?: Entry;
  // The user hit Stop (or the stream dropped) mid-turn; the partial is saved and
  // the `stopped` event already said. Nothing should run after it.
  stopped: boolean;
  // Every tool this turn ran, in order, with its raw result. The caller reads
  // whatever domain signals it cares about off these.
  dispatched: DispatchedTool<ToolResult>[];
};

export async function runHankTurn(args: HankTurnArgs): Promise<HankTurnResult> {
  const { client, model, billedToServer } = await resolveLlmClient(
    args.userId,
    {
      model: HANK_MODEL,
    },
  );
  const loaded = await loadSessionMessages(args.sessionId, {
    unstoredOpening: args.unstoredOpening,
  });

  // A history that ends on a finished reply, or on something the screen showed
  // and is waiting to have answered, holds nothing new to respond to — and
  // calling the model on a trailing assistant turn is an invalid prefill, which
  // DeepSeek 400s. Stop instead of making the doomed call. loadSessionMessages
  // computes this from the RAW rows, because provenance re-roling can move the
  // terminal off the assistant channel — see endsAwaitingUser.
  if (loaded.endsAwaitingUser && !args.openingNudge) {
    return {
      agentCalledTool: false,
      spoke: false,
      stopped: false,
      dispatched: [],
    };
  }
  const history = applyHistoryCacheMarker(
    args.openingNudge
      ? withOpeningNudge(loaded.messages, args.openingNudge)
      : loaded.messages,
  );
  const system = await args.buildSystem({
    assistantHasSpoken: history.some(
      (m) =>
        m.role === "assistant" &&
        (typeof m.content === "string"
          ? m.content.trim() !== ""
          : m.content.some((b) => b.type === "text" && b.text.trim() !== "")),
    ),
  });

  const turn = await runAgentTurn<UiEvent, WidgetKind, ToolResult, Entry>({
    ...args,
    client,
    model,
    maxTokens: HANK_MAX_TOKENS,
    reasoning: HANK_REASONING,
    system: system.full,
    tools: hankTools(),
    // The sections that change every message ride after the conversation, so
    // the conversation stays a cached prefix (see AfterHistorySection). Never
    // persisted: each call gets a fresh one.
    history: system.afterHistory
      ? [...history, systemMessage(system.afterHistory)]
      : history,
  });

  await appendAssistantMessage(args.sessionId, turn.content, {
    id: turn.messageId,
    runId: args.runId,
    turnIndex: args.turnIndex,
    traces: turn.traces,
    ...(turn.stopped || turn.errored != null ? { stoppedByUser: true } : {}),
  });
  if (turn.toolResults.length > 0) {
    await appendToolResultMessage(args.sessionId, turn.toolResults, {
      runId: args.runId,
      turnIndex: args.turnIndex,
    });
  }
  // This row carries the id runAgentTurn already announced on the stream — pass
  // it through, or the client's live bubble and this row are different messages
  // and the turn re-shuffles on screen when the reconcile lands.
  if (turn.emittedStatusLines.length > 0) {
    await appendAssistantMessage(
      args.sessionId,
      turn.emittedStatusLines.map(
        (text) =>
          ({
            type: "pipeline_status",
            text,
          }) as unknown as Anthropic.ContentBlock,
      ),
      {
        id: turn.statusLinesMessageId,
        runId: args.runId,
        turnIndex: args.turnIndex,
      },
    );
  }

  // Release the rows runAgentTurn announced. This turn is the one emitter that
  // writes its own — its assistant row carries `thinking` / `tool_use` blocks
  // the stream never sees, so recordTranscript can't build it — and the release
  // is what hands the stream back, so whatever runs after this turn (a queued
  // procedure, the what's-next picker) gets persisted again.
  await args.say({ type: "message_end" });

  await recordUsage({
    userId: args.userId,
    operation: "chat",
    model,
    billedToServer,
    usage: turn.usage,
    sessionId: args.sessionId,
    toolName: turn.dispatched[0]?.name,
    notes:
      turn.errored != null
        ? `pipeline=chat interrupted_error`
        : turn.stopped
          ? `pipeline=chat stopped_by_user`
          : `pipeline=chat stop_reason=${turn.stopReason ?? "?"}`,
    runId: args.runId,
    messageId: turn.messageId,
    ...(await captureTurn("chat", system, turn)),
  });

  if (turn.stopped) await args.say({ type: "stopped" });

  // Genuine mid-stream fault: the partial is saved above (resumable); re-throw
  // so the error still surfaces (key modal / error bubble) up through the chat
  // route. `errored` is a caught value (`unknown`); the explicit local re-widens
  // it after `!= null` narrowing so it's re-thrown as-is, not coerced.
  if (turn.errored != null) {
    const fault: unknown = turn.errored;
    throw fault;
  }

  return {
    agentCalledTool: turn.content.some((b) => b.type === "tool_use"),
    spoke: turn.content.some((b) => b.type === "text" && b.text.trim() !== ""),
    ...(turn.stopped || !turn.queued ? {} : { queued: turn.queued }),
    stopped: turn.stopped,
    dispatched: turn.dispatched,
  };
}

// End the history on the step's opening instruction: a synthetic, NON-persisted
// user turn. It joins a user turn that is already last — a click's label, the
// results of the hand-off that led here — because that turn alone doesn't say
// what the step is for. Parenthesized by convention at the call site so the
// model reads it as a system nudge rather than literal user words to echo.
function withOpeningNudge(
  history: Anthropic.MessageParam[],
  nudge: string,
): Anthropic.MessageParam[] {
  const nudgeBlock: Anthropic.TextBlockParam = { type: "text", text: nudge };
  const last = history[history.length - 1];
  if (last?.role !== "user") {
    return [...history, { role: "user", content: [nudgeBlock] }];
  }
  const said: Anthropic.ContentBlockParam[] =
    typeof last.content === "string"
      ? [{ type: "text", text: last.content }]
      : last.content;
  return [
    ...history.slice(0, -1),
    { role: "user", content: [...said, nudgeBlock] },
  ];
}
