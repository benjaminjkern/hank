// Top-level chat entry point — the function /api/chat/route.ts invokes per user
// message. See docs/runtime.md for the architectural overview.
//
// It owns THE RUN and nothing else: everything here is true of any message
// regardless of what the message says.
//   1. Concurrency guard via claimSessionForNewRun — if a LIVE prior run is in
//      flight, say ALREADY_STREAMING and bail before persisting anything (a
//      stale/aborted-but-wedged run is reclaimed instead of blocking).
//   2. An AbortController the Stop endpoint can find, and a runId every row the
//      run produces is stamped with. The run watch (platform/agent/runWatch.ts)
//      ends a run that outlasts RUN_MAX_MS — so this always settles, and its
//      caller needs no timer.
//   3. Hand the whole message to `runChat` — the chat procedure — with a `say`
//      wrapped in `recordTranscript`, which persists every content event the
//      run says before it reaches the caller's `say`.
//   4. Classify how the run ENDED: a user Stop is a clean end, a missing key is
//      the modal's to fix, and anything else is a failure that gets a
//      transcript row of its own.
//
// Work that needs longer than one run has ends with `continues` in place of
// `done`: whatever runChat had no time for, packed up for the client to post
// straight back. The run that answers opens here like any other, on that
// instead of on a message (contracts/continuation.ts).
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
// run the way Stop would. A run carrying on from another is that same work, so
// the budget doesn't stop it either. See platform/runs/serverKeyBudget.ts.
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
import {
  encodeContinuation,
  type Continuation,
  type Say,
} from "@/server/contracts";
import {
  abandonRun,
  clearActiveRun,
  claimSessionForNewRun,
  registerActiveRun,
  takeQueuedMessages,
} from "@/server/platform/agent/activeRuns";
import {
  RunEndedError,
  watchRun,
  type RunWatch,
} from "@/server/platform/agent/runWatch";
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
import { MAX_CONTINUATIONS, RUN_MAX_MS } from "@/shared/runLimits";
import { isUserAbortError } from "@/shared/utils/abort";
import { nowMs } from "@/shared/utils/now";

type RunUserMessageArgs = {
  userId: string;
  // Where the run's events go — the chat route's SSE writer. Resolves once the
  // event is on its way; the run awaits each one, so events reach it in order.
  say: Say<LoopEvent>;
  userMessage: string;
  attachmentIds?: string[];
  // What an earlier run of the same message left to this one. `userMessage` is
  // empty then: it's in the transcript already.
  continuation?: Continuation;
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

// How long the notice about an abandoned run may take to save. The database
// being unreachable is one of the things that wedges a run, and the request
// has little time left by then.
const NOTICE_WRITE_MS = 5_000;

export async function runUserMessage(args: RunUserMessageArgs): Promise<void> {
  const runController = new AbortController();
  if (args.signal) {
    if (args.signal.aborted) runController.abort();
    else {
      args.signal.addEventListener("abort", () => runController.abort(), {
        once: true,
      });
    }
  }
  const watch = watchRun(runController);
  let abandoned = false;
  const say: Say<LoopEvent> = async (event) => {
    // An abandoned run that comes back to life has nobody to talk to, and its
    // session may belong to a newer run: stop it at the first thing it says.
    if (abandoned) throw new DOMException("run abandoned", "AbortError");
    await args.say(event);
  };
  try {
    const outcome = await Promise.race([
      performRun({ ...args, say }, runController, watch),
      watch.wedged,
    ]);
    if (outcome !== "wedged") return;
    abandoned = true;
    const err = new RunEndedError();
    const sessionId = abandonRun(runController);
    if (sessionId) await saveNoticeInTime(sessionId, err);
    throw err;
  } finally {
    watch.stop();
  }
}

// The abandoned run's error row, given up on if the write hangs too.
async function saveNoticeInTime(
  sessionId: string,
  err: RunEndedError,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    appendRunError(sessionId, err.message).catch(() => {}),
    new Promise((resolve) => {
      timer = setTimeout(resolve, NOTICE_WRITE_MS);
    }),
  ]);
  clearTimeout(timer);
}

async function performRun(
  args: RunUserMessageArgs,
  runController: AbortController,
  watch: RunWatch,
): Promise<void> {
  const { continuation } = args;
  if (
    !continuation &&
    isServerKeyBudgetSpent(await loadServerKeyBudget(args.userId))
  ) {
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
  // A run that was already aborted and hasn't unwound doesn't count: it's
  // reclaimed, and this message goes through. Reject before persisting anything;
  // the client maps ALREADY_STREAMING to a transient notice that restores the
  // user's typed text into the composer.
  if (!claimSessionForNewRun(sessionId)) {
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
  registerActiveRun(
    sessionId,
    args.userId,
    runController,
    continuation?.queued ?? [],
  );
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
    const timesContinued = continuation?.timesContinued ?? 0;
    const unfinished = await withCaptureContext({ runId }, () =>
      runChat({
        userId: args.userId,
        sessionId,
        say,
        userMessage: args.userMessage,
        attachmentIds: args.attachmentIds ?? [],
        panelPath: args.panelPath,
        unfinished: continuation?.unfinished,
        mayContinue: timesContinued < MAX_CONTINUATIONS,
        timeZone: args.timeZone,
        signal: runController.signal,
        runId,
        trace: runTrace.trace,
        // When the watch will end this run however well it's going. Long
        // steps read it to stand down cleanly first.
        deadlineAt: nowMs() + RUN_MAX_MS,
      }),
    );
    // A run that unwound from the watch's abort didn't finish, however cleanly
    // it returned.
    if (watch.ended()) throw new RunEndedError();
    if (unfinished && runController.signal.aborted) {
      // Stopped while it was standing down: what's left stays left.
      await args.say({ type: "stopped" });
    } else if (unfinished) {
      await args.say({
        type: "continues",
        continuation: encodeContinuation({
          unfinished,
          timesContinued: timesContinued + 1,
          queued: takeQueuedMessages(sessionId),
        }),
      });
      return;
    }
    await args.say({ type: "done" });
  } catch (thrown) {
    // What unwinds from the watch's abort looks like a Stop. It wasn't the
    // user's, so it gets the notice a failure gets.
    const err = watch.ended() ? new RunEndedError() : thrown;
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
    clearActiveRun(sessionId, runController);
    await runTrace.save();
  }
}
