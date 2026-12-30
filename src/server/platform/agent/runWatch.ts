// Ends a run that has stopped making progress, so nobody is left waiting on it.
//
// Nothing else can: the stream's keepalive hides a silent run from the client,
// and a run stuck on an await that never settles never reaches its own
// `finally`. The run's owner races its work against `wedged`, which is what
// makes "this run ends" true whatever the work does.
//
// Ending one is two steps. The abort comes first, exactly as Stop would, and
// nearly every run unwinds from it with what it had saved. Only one that
// ignores the abort too gets abandoned.

import { RUN_MAX_MS, RUN_STALL_MS } from "@/shared/runLimits";
import { nowMs } from "@/shared/utils/now";

// How long an aborted run has to save its partial work and unwind.
const UNWIND_MS = 20_000;

export type RunEndedBy = "stalled" | "too_long";

const REASON: Record<RunEndedBy, string> = {
  stalled: "The run stopped making progress, so it was ended.",
  too_long: `The run was still going after ${RUN_MAX_MS / 60_000} minutes, so it was ended.`,
};

export class RunEndedError extends Error {
  constructor(readonly endedBy: RunEndedBy) {
    super(REASON[endedBy]);
    this.name = "RunEndedError";
  }
}

export type RunWatch = {
  // Something happened. Cheap enough to call on every event.
  signOfLife: () => void;
  // Set once the watch has ended the run; undefined while it's healthy, and for
  // a run that ended any other way.
  endedBy: () => RunEndedBy | undefined;
  // Resolves once the run has ignored its abort. Otherwise never settles.
  wedged: Promise<RunEndedBy>;
  stop: () => void;
};

export function watchRun(
  controller: AbortController,
  limits: { stallMs?: number; maxMs?: number; unwindMs?: number } = {},
): RunWatch {
  const stallMs = limits.stallMs ?? RUN_STALL_MS;
  const maxMs = limits.maxMs ?? RUN_MAX_MS;
  const unwindMs = limits.unwindMs ?? UNWIND_MS;
  let lastSign = nowMs();
  let endedBy: RunEndedBy | undefined;
  let giveUp: (by: RunEndedBy) => void = () => {};
  const wedged = new Promise<RunEndedBy>((resolve) => {
    giveUp = resolve;
  });

  let stallTimer: ReturnType<typeof setTimeout>;
  let unwindTimer: ReturnType<typeof setTimeout> | undefined;
  const end = (by: RunEndedBy) => {
    if (endedBy) return;
    endedBy = by;
    clearTimeout(stallTimer);
    clearTimeout(maxTimer);
    controller.abort();
    unwindTimer = setTimeout(() => giveUp(by), unwindMs);
  };
  // Re-armed for whatever is left since the last sign, rather than reset on
  // every one: a streamed reply gives hundreds.
  const checkForStall = () => {
    const silentFor = nowMs() - lastSign;
    if (silentFor >= stallMs) end("stalled");
    else stallTimer = setTimeout(checkForStall, stallMs - silentFor);
  };
  stallTimer = setTimeout(checkForStall, stallMs);
  const maxTimer = setTimeout(() => end("too_long"), maxMs);

  return {
    signOfLife: () => {
      lastSign = nowMs();
    },
    endedBy: () => endedBy,
    wedged,
    stop: () => {
      clearTimeout(stallTimer);
      clearTimeout(maxTimer);
      clearTimeout(unwindTimer);
    },
  };
}
