// How much of a run each kind of step has to have in front of it to be started:
// for the chat loop between steps, Hank's step between turns, and a procedure
// about to file what it did. With less, it's left to the next run, which has a
// whole one.
//
// Handing a step over costs the user about a second, and starting one that
// doesn't fit costs them the step, so these are the longest each has been seen
// to take, with room to spare.

import type { Entry } from "@/server/contracts";
import { timeLeftMs } from "@/server/platform/agent/timeLeft";
import type { RunContext } from "@/server/platform/runContext";

// Drafting an application, with its critique, is the longest step that can't
// stand down partway.
const STEP_MS = 170_000;
// One of Hank's turns: his reply, plus whatever tool he calls in it.
const HANK_TURN_MS = 120_000;
// Reads a few rows and puts something on screen.
const DISPLAY_MS = 30_000;
// Consolidating memory and compacting the transcript.
const FILING_MS = 120_000;

function budgetFor(next: Entry): number {
  switch (next.kind) {
    case "opportunity":
    case "show_whats_next":
      return DISPLAY_MS;
    case "hank":
      return HANK_TURN_MS;
    default:
      return STEP_MS;
  }
}

export function hasTimeFor(
  run: Pick<RunContext, "deadlineAt">,
  next: Entry,
): boolean {
  return timeLeftMs(run) >= budgetFor(next);
}

export function hasTimeToFile(run: Pick<RunContext, "deadlineAt">): boolean {
  return timeLeftMs(run) >= FILING_MS;
}
