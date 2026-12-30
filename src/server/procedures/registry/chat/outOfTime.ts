// Whether the run has no room for another step, for the chat loop between steps
// and Hank's step between turns.

import { nowMs } from "@/shared/utils/now";

// Don't START anything with less than this left before the run's deadline — a
// walkthrough that begins with seconds to spare is the one that gets cut off
// mid-write. The step that's already running reads `deadlineAt` itself and bails
// resumably.
const MIN_STEP_BUDGET_MS = 60_000;

export function outOfTime(deadlineAt: number | undefined): boolean {
  return deadlineAt !== undefined && deadlineAt - nowMs() < MIN_STEP_BUDGET_MS;
}
