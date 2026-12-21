// The card that follows an add — the role search's picks, or the companies a
// discovery round landed. Per answer:
//   - "role" → work that role (startOnRole). Typed equivalent: work_on_job.
//   - "company" → walk that company (startOnCompany). Typed equivalent:
//     company_walkthrough.
//   - "find_more" → Hank asks what the next discovery round should look for.
//     Typed equivalent: find_companies.
//   - "done" → only offered when the round added nothing: the what's-next
//     picker. Typed equivalent: show_whats_next.
//
// Leaving discovery is a topic boundary, the same event the end of a company is,
// so starting on a company it added — or leaving a round that decided something
// — files the round away. "Find more" stays in it. The role search's commit
// already filed its stretch away, so a role pick reports nothing ended.

import type { StepOutcome } from "@/server/contracts";

import {
  parseJustAddedPickerSubmission,
  type JustAddedPickerSubmission,
} from "../parse";
import { startOnCompany, startOnRole } from "../startWork";

import type { WidgetAnswerDef } from "./types";

// "Find more" says they want another round, not what it should contain.
const FIND_MORE_NUDGE =
  "(They just finished adding companies and want another round. Ask what to look for this time — a different sector, stage, or angle from the batch they just saw. Don't search yet.)";

export const justAddedPickerAnswer: WidgetAnswerDef<JustAddedPickerSubmission> =
  {
    parse: parseJustAddedPickerSubmission,
    answer: async (submission, args): Promise<StepOutcome> => {
      switch (submission.choice) {
        case "role":
          return await startOnRole(args, submission.jobId);
        case "company":
          return {
            ...(await startOnCompany(args, submission.companyId)),
            ended: "discovery",
          };
        case "find_more":
          return { next: { kind: "hank", nudge: FIND_MORE_NUDGE } };
        case "done":
          return {
            next: { kind: "show_whats_next" },
            ...(submission.settled > 0 ? { ended: "discovery" as const } : {}),
          };
      }
    },
  };
