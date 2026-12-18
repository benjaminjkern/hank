// Top-level chat entry point — the function /api/chat/route.ts invokes per user
// message. See docs/runtime.md for the architectural overview.
//
// It owns THE RUN and nothing else: everything here is true of any message
// regardless of what the message says.
//   1. Concurrency guard via claimSessionForNewRun — if a LIVE prior run is in
//      flight, say ALREADY_STREAMING and bail before persisting anything (a
//      stale/aborted-but-wedged run is reclaimed instead of blocking).
//   2. An AbortController the Stop endpoint can find, and a runId every row the
//      run produces is stamped with.
//   3. Hand the whole message to `runChat` — the chat procedure — with a `say`
//      wrapped in `recordTranscript`, which persists every content event the
//      run says before it reaches the caller's `say`.
//   4. Classify how the run ENDED: a user Stop is a clean end, a missing key is
//      the modal's to fix, and anything else is a failure that gets a
//      transcript row of its own.
//
// The key gate is a CATCH, not a pre-flight, and it has to stay one: `runChat`
// opens by writing the user's message, so bailing before it runs would drop
// what they typed on the floor of the very failure the modal asks them to fix.
// Every path to a missing key throws one of two error types, so catching them
// here needs no probe of its own.
//
// The budget gate is the opposite, and deliberately: a spent budget is nothing
// the user can fix by retrying, so the message is refused BEFORE anything is
// written (the client hands the text back to the composer). Once a run is
// open, the budget no longer stops it — only the ceiling does, by aborting the
// run the way Stop would. See platform/runs/serverKeyBudget.ts.
//
// What the message MEANS is deliberately not here. Which widget answer commits,
// which procedure runs next, whether the profile is
// thin enough to elicit against, what it means that a company ended — all of it
// lives in procedures/registry/chat/, because all of it is a product decision.
// This layer must stay able to run a turn without knowing what a company is.
//
// Aborts (user-pressed Stop) propagate via runController.signal all the way down
// through the procedure → sub-agents.

import {
  appendRunError,
  getOrCreateActiveSession,
  recordTranscript,
} from "@/server/agent/session";
import type { Say } from "@/server/contracts";
import {
  clearActiveRun,
  claimSessionForNewRun,
  registerActiveRun,
} from "@/server/platform/agent/activeRuns";
import { classifyLlmError } from "@/server/platform/llm/classifyLlmError";
import {
  NoAnthropicKeyError,
  NoDeepseekKeyError,
  ServerKeyBudgetSpentError,
} from "@/server/platform/llm/resolveClient";
import { withCaptureContext } from "@/server/platform/runs/captureContext";
import { newRunTreeId } from "@/server/platform/runs/ids";
import { openRunTrace } from "@/server/platform/runs/runTrace";
import {
  isServerKeyBudgetSpent,
  loadServerKeyBudget,
  watchServerKeyCeiling,
} from "@/server/platform/runs/serverKeyBudget";
// The one sanctioned runtime→domain edge: runUserMessage opens THE RUN and
// hands the message to runChat. This import IS the handoff — see AGENTS.md
// "runtime/ is the one part of agent/ that may not know what a company is".
// eslint-disable-next-line boundaries/dependencies -- documented handoff exception
import { runChat } from "@/server/procedures/registry/chat";
import type { LoopEvent } from "@/shared/chatStream";
import { isUserAbortError } from "@/shared/utils/abort";
import { nowMs } from "@/shared/utils/now";

type RunUserMessageArgs = {
  userId: string;
  // Where the run's events go — the chat route's SSE writer. Resolves once the
  // event is on its way; the run awaits each one, so events reach it in order.
  say: Say<LoopEvent>;
  userMessage: string;
  attachmentIds?: string[];
  // The right panel's URL path when the user sent this — context for Hank,
  // carried through untouched.
  panelPath?: string;
  signal?: AbortSignal;
  // The browser's IANA timezone (e.g. "America/Los_Angeles"), sent per message.
  // Flows to the # Today block and the event tools so logged times land at the
  // right instant rather than midnight UTC. Undefined (old clients / replay)
  // falls back to UTC everywhere it's read.
  timeZone?: string;
  // Test-only override. Production callers (chat route, API endpoints) omit
  // this and the function uses getOrCreateActiveSession(userId). Scenarios
  // set TEST_SESSION_ID here so runUserMessage exercises the cold-start /
  // dispatcher branches without mutating the user's real chat session.
  sessionIdOverride?: string;
};

// A prior run older than this (and not already aborted) is treated as stale and
// reclaimed by claimSessionForNewRun so it can't lock the session. Matches the
// chat route's MAX_RUN_MS cap — the cap aborts at this age anyway, so the
// aborted-controller check normally fires first; this is the belt-and-suspenders
// bound for the rare case the cap timer didn't run.
const RUN_MAX_AGE_MS = 5 * 60_000;

export async function runUserMessage(args: RunUserMessageArgs): Promise<void> {
  if (isServerKeyBudgetSpent(await loadServerKeyBudget(args.userId))) {
    await args.say({
      type: "error",
      code: "SERVER_KEY_BUDGET_SPENT",
      message: "This account's free usage has run out.",
    });
    return;
  }

  // 1. Get/create the active session. Scenarios can pass `sessionIdOverride` to
  // target the test session instead.
  const sessionId =
    args.sessionIdOverride ?? (await getOrCreateActiveSession(args.userId)).id;

  // Refuse a second runUserMessage on the same ChatSession while one is GENUINELY
  // in flight. The UI's canSend gate prevents this in normal use, but a two-tab
  // race or a torn SSE that left the previous run still writing tool result rows
  // would otherwise interleave writes and leave the conversation unreplayable.
  // But a run that already aborted (Stop / the route's MAX_RUN_MS cap fired) yet
  // never unwound — wedged on a hung await so its finally never cleared the
  // registry — must NOT lock the user out until a process restart. That was the
  // "couldn't chat, only a refresh fixed it" trap. claimSessionForNewRun
  // reclaims such a stale run and lets this message through; it refuses only a
  // live one. Reject before persisting anything; the client maps ALREADY_STREAMING
  // to a transient notice that restores the user's typed text into the composer.
  if (!claimSessionForNewRun(sessionId, RUN_MAX_AGE_MS)) {
    await args.say({
      type: "error",
      code: "ALREADY_STREAMING",
      message:
        "Hank is still working on the previous message. Wait for it to finish, then resend.",
    });
    return;
  }

  // Register this run so /api/chat/stop can locate the AbortController and
  // so re-entry attempts hit the guard above. Always cleared in finally.
  const runController = new AbortController();
  if (args.signal) {
    if (args.signal.aborted) runController.abort();
    else {
      args.signal.addEventListener("abort", () => runController.abort(), {
        once: true,
      });
    }
  }
  registerActiveRun(sessionId, args.userId, runController);
  // Spending up to the ceiling mid-run ends it as a Stop: what was said is
  // saved, and the client learns why from its end-of-turn refetch.
  const stopWatchingCeiling = watchServerKeyCeiling(args.userId, () =>
    runController.abort(),
  );

  // Run-tree capture (admin /admin/runs): one id for this whole runUserMessage
  // call. Stamped on every ChatMessage / TokenUsage / SubAgentRun row it (and
  // everything it drives) produces so the inspector groups the run.
  const runId = newRunTreeId();
  // The run is the root of its own trace: every procedure span below gets a
  // parent, even the ones no tool call opened.
  const runTrace = openRunTrace({ runId, userId: args.userId, sessionId });

  try {
    // recordTranscript is the ONE writer of streamed chat content — wrapping the
    // `say` the whole procedure talks through is what makes "anything the user
    // saw has a row" true of every path rather than of whichever emitters
    // remembered to persist.
    const say = recordTranscript({ sessionId, runId }, args.say);
    // Run-tree capture: every TokenUsage / SubAgentRun row anything in this run
    // writes is stamped with the runId (a tool dispatch layers its own message
    // and tool ids on top).
    await withCaptureContext({ runId }, () =>
      runChat({
        userId: args.userId,
        sessionId,
        say,
        userMessage: args.userMessage,
        attachmentIds: args.attachmentIds ?? [],
        panelPath: args.panelPath,
        timeZone: args.timeZone,
        signal: runController.signal,
        runId,
        trace: runTrace.trace,
        // The route's cap and the stale-run reclaim share the same age bound,
        // so this is when the cap will abort the run. Long fan-outs read it to
        // stand down cleanly first.
        deadlineAt: nowMs() + RUN_MAX_AGE_MS,
      }),
    );
    await args.say({ type: "done" });
  } catch (err) {
    // A user Stop that reaches HERE came from the deterministic layer, which
    // re-throws it rather than degrading it: runSubAgent does, and so does
    // scrapeUrl (returning a failed scrape instead would read as "this board is
    // unreadable" and set the company BLOCKED). A Stop inside a Hank turn never
    // arrives — runAgentTurn already turns it into `stopped`. Either way it's a
    // clean end, and letting it out of the run would surface the abort as a
    // chat error banner instead of the stopped pill.
    //
    // The budget ceiling is the same clean end: reaching it aborts the run, and
    // this error is just what a call sees if it asks for the key in the moment
    // before that abort lands.
    if (isUserAbortError(err) || err instanceof ServerKeyBudgetSpentError) {
      await args.say({ type: "stopped" });
      await args.say({ type: "done" });
    } else if (
      err instanceof NoAnthropicKeyError ||
      err instanceof NoDeepseekKeyError
    ) {
      // No usable key for HANK_MODEL — today NoDeepseekKeyError (→
      // NO_DEEPSEEK_KEY); the Anthropic arm covers HANK_MODEL ever moving to
      // Claude. The blocking modal is the fix path, so this gets no transcript
      // row (same reason the classified key/credit faults below don't) — but
      // the user's message is already persisted, so it's waiting for them once
      // they've pasted a key.
      await args.say({ type: "error", code: err.code, message: err.message });
      await args.say({ type: "done" });
    } else {
      // A genuine failure. Record it in the transcript BEFORE re-throwing: the
      // route turns the throw into an SSE `error` + `done`, and that `done` makes
      // the client reconcile from the DB — which would replace away an error that
      // only ever existed in client memory (it flashed, then vanished). The row is
      // what makes it stick, and what lets the user expand it after the fact.
      // Key/credit failures are excluded because the blocking modal is their fix
      // path; a chat row would double up on it.
      //
      // Best-effort, and the swallow is load-bearing: the class of failure this
      // records includes the DB itself being unreachable, so letting the write's
      // own throw escape would replace the real error with a worse one.
      if (!classifyLlmError(err)) {
        try {
          await appendRunError(
            sessionId,
            err instanceof Error ? err.message : String(err),
            { runId },
          );
        } catch {
          // Nothing left to do — the SSE error below is the only surface.
        }
      }
      throw err;
    }
  } finally {
    stopWatchingCeiling();
    clearActiveRun(sessionId);
    await runTrace.save();
  }
}
