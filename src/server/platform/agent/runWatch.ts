// Ends a run that outlasts RUN_MAX_MS, so it ends itself, with its work saved
// and a word to the user, rather than being cut off by the host.
//
// Ending one is two steps. The abort comes first, exactly as Stop would, and
// nearly every run unwinds from it with what it had saved. One stuck on an
// await that never settles doesn't, and never reaches its own `finally`: the
// run's owner races its work against `wedged`, which is what makes "this run
// ends" true whatever the work does.

import { RUN_MAX_MS } from "@/shared/runLimits";

// How long an aborted run has to save its partial work and unwind. With
// RUN_MAX_MS and the owner's notice, this has to fit inside the request.
const UNWIND_MS = 15_000;

export class RunEndedError extends Error {
  constructor() {
    super(
      "This step took longer than one reply can run for, so it was stopped partway. Anything it finished is saved.",
    );
    this.name = "RunEndedError";
  }
}

export type RunWatch = {
  // True once the watch has ended the run; false while it's going, and for a
  // run that ended any other way.
  ended: () => boolean;
  // Resolves once the run has ignored its abort. Otherwise never settles.
  wedged: Promise<"wedged">;
  stop: () => void;
};

export function watchRun(controller: AbortController): RunWatch {
  let ended = false;
  let giveUp: (outcome: "wedged") => void = () => {};
  const wedged = new Promise<"wedged">((resolve) => {
    giveUp = resolve;
  });
  let unwindTimer: ReturnType<typeof setTimeout> | undefined;
  const maxTimer = setTimeout(() => {
    ended = true;
    controller.abort();
    unwindTimer = setTimeout(() => giveUp("wedged"), UNWIND_MS);
  }, RUN_MAX_MS);

  return {
    ended: () => ended,
    wedged,
    stop: () => {
      clearTimeout(maxTimer);
      clearTimeout(unwindTimer);
    },
  };
}
