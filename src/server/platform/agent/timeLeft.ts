import type { RunContext } from "@/server/platform/runContext";
import { nowMs } from "@/shared/utils/now";

// How much of the run is left before it's aborted; Infinity outside a run. What
// to do with little of it is the reader's own call.
export function timeLeftMs(run: Pick<RunContext, "deadlineAt">): number {
  return run.deadlineAt === undefined ? Infinity : run.deadlineAt - nowMs();
}
