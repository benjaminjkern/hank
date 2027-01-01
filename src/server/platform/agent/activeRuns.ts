// In-memory registry of active runUserMessage invocations, one per
// ChatSession. Lives in process memory only — a server restart orphans any
// in-flight run, but the next user message replays cleanly via
// repairOrphanToolUses in session.ts. Used by:
//   - POST /api/chat (the runUserMessage entrypoint claims the session on
//     entry, clears in finally) — also serves the ALREADY_STREAMING guard via
//     claimSessionForNewRun (see src/server/agent/runtime/runUserMessage.ts)
//   - POST /api/chat/stop (a single Stop press aborts the run's controller,
//     tearing down the in-flight model stream + tool call immediately; the
//     runner degrades to the partial and persists it — see runAgentTurn.ts)
//   - /api/chat/queue (a message the user sends while the run is going waits
//     here until the run is between steps and takes it — see takeQueuedMessages)
//   - GET /api/session (`runActive`, so a client with no live stream can tell a
//     run is still draining)

import { newRunTreeId } from "@/server/platform/runs/ids";

// A message the user sent while their run was still going. The run writes it
// into the transcript the next time it's between steps; until then it lives
// only here, so a run that ends without taking it (Stop, a crash, a restart)
// drops it, and the client — which still holds the text — decides what to do.
export type QueuedMessage = {
  // The ChatMessage id the row WILL have, minted when the message is queued so
  // the client can recognise the row from a refetch even if it never saw the
  // stream event that announced it.
  messageId: string;
  // The client's own id for the message, echoed back when it's delivered.
  queueId: string;
  text: string;
  // The page the client was on when they sent it (its URL path), carried
  // untouched for whoever reads it.
  panelPath?: string;
};

type ActiveRun = {
  controller: AbortController;
  userId: string;
  queued: QueuedMessage[];
};

const activeRuns = new Map<string, ActiveRun>();

export function registerActiveRun(
  sessionId: string,
  userId: string,
  controller: AbortController,
  // Messages the run this one carries on from never got to.
  queued: QueuedMessage[],
): void {
  activeRuns.set(sessionId, { controller, userId, queued: [...queued] });
}

// Whether the session is still this run's. A run that wedged and was reclaimed
// (claimSessionForNewRun) can come back to life while its successor is going.
export function holdsSession(
  sessionId: string,
  controller: AbortController,
): boolean {
  return activeRuns.get(sessionId)?.controller === controller;
}

// Let go of the session at the end of a run, unless it has passed to another.
// Anything still queued goes with the run: whoever sent it holds the text and
// takes it from here.
export function clearActiveRun(
  sessionId: string,
  controller: AbortController,
): void {
  if (holdsSession(sessionId, controller)) activeRuns.delete(sessionId);
}

// Let go of a run by its controller, for whoever is ending it from outside and
// knows nothing else about it. Returns the session it was holding, or null when
// it held none.
export function abandonRun(controller: AbortController): string | null {
  for (const [sessionId, run] of activeRuns) {
    if (run.controller !== controller) continue;
    activeRuns.delete(sessionId);
    return sessionId;
  }
  return null;
}

export function getActiveRun(
  sessionId: string,
): { userId: string; controller: AbortController } | null {
  const run = activeRuns.get(sessionId);
  if (!run) return null;
  return { userId: run.userId, controller: run.controller };
}

// Whether any session of this user's has a run going — for a caller that knows
// the person, not which chat.
export function userHasActiveRun(userId: string): boolean {
  for (const run of activeRuns.values()) {
    if (run.userId === userId && !run.controller.signal.aborted) return true;
  }
  return false;
}

// Hold a message for the session's live run. Null when there is no run to take
// it — none at all, someone else's, or one already stopping — and the caller
// sends it as a message of its own instead.
export function queueMessageForActiveRun(
  sessionId: string,
  userId: string,
  message: Omit<QueuedMessage, "messageId">,
): { messageId: string } | null {
  const run = activeRuns.get(sessionId);
  if (run?.userId !== userId || run.controller.signal.aborted) return null;
  const messageId = newRunTreeId();
  run.queued.push({ ...message, messageId });
  return { messageId };
}

// Take a queued message back before the run gets to it. False when it's no
// longer waiting — already delivered, or its run is gone.
export function withdrawQueuedMessage(
  sessionId: string,
  userId: string,
  messageId: string,
): boolean {
  const run = activeRuns.get(sessionId);
  if (run?.userId !== userId) return false;
  const i = run.queued.findIndex((m) => m.messageId === messageId);
  if (i === -1) return false;
  run.queued.splice(i, 1);
  return true;
}

export function hasQueuedMessages(sessionId: string): boolean {
  return (activeRuns.get(sessionId)?.queued.length ?? 0) > 0;
}

// Everything waiting, oldest first, removed in the same synchronous step — so a
// message is either taken by the run or still withdrawable, never both.
export function takeQueuedMessages(sessionId: string): QueuedMessage[] {
  const run = activeRuns.get(sessionId);
  if (!run || run.queued.length === 0) return [];
  return run.queued.splice(0);
}

// Claim the session for a new run, reclaiming a STALE prior run instead of
// blocking on it. A run is stale when its controller was already aborted — Stop,
// or the run watch, ended it and it hasn't unwound (a hung await, a loop that
// never checks the signal). A stale run must not lock the user out. Returns true
// when the caller may start a fresh run (session was clear or just reclaimed);
// false when a live run holds it (the ALREADY_STREAMING refusal, which prevents
// interleaved DB writes). A run that never ends on its own is the run watch's to
// end (runWatch.ts), so there is no age limit here.
export function claimSessionForNewRun(sessionId: string): boolean {
  const run = activeRuns.get(sessionId);
  if (!run) return true;
  if (!run.controller.signal.aborted) return false;
  activeRuns.delete(sessionId);
  return true;
}
