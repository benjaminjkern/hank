// The card that follows an add — the role search's picks, or the companies a
// discovery round landed. Per answer:
//   - "role" → work that role (startOnRole). Typed equivalent: work_on_job.
//   - "company" → walk that company (startOnCompany). Typed equivalent:
//     company_walkthrough.
//   - "find_more" → Hank asks what the next discovery round should look for.
//     Typed equivalent: find_companies.
//   - "similar_companies" → a company search steered by the companies behind
//     the role search's picks. Typed equivalent: find_companies, with a
//     direction naming them.
//   - "done" → only offered when the round added nothing: the what's-next
//     picker. Typed equivalent: show_whats_next.
//
// Leaving discovery is a topic boundary, the same event the end of a company is,
// so starting on a company it added — or leaving a round that decided something
// — files the round away. "Find more" stays in it. The role search's commit
// already filed its stretch away, so a role pick reports nothing ended, and
// neither does asking for similar companies.

import { statusEvent } from "@/server/contracts";
import type { StepOutcome } from "@/server/contracts";
import { prisma } from "@/server/db/prisma";
import { joinList } from "@/shared/utils/text";

import {
  parseJustAddedPickerSubmission,
  type JustAddedPickerSubmission,
} from "../parse";
import { startOnCompany, startOnRole } from "../startWork";

import type { WidgetAnswerDef } from "./types";

// "Find more" says they want another round, not what it should contain.
const FIND_MORE_NUDGE =
  "(They just finished adding companies and want another round. Ask what to look for this time — a different sector, stage, or angle from the batch they just saw. Don't search yet.)";

// The most companies a "similar" search is steered by. Past a handful the
// direction stops describing a kind of company and starts listing a watchlist.
const SIMILAR_TO_CAP = 6;

// The picks' companies the user is following, in the order the card had them.
// Read here rather than trusted from the click: the card can outlive a company
// the user has since dropped.
async function loadFollowedCompanyNames(
  userId: string,
  companyIds: string[],
): Promise<string[]> {
  const rows = await prisma.company.findMany({
    where: {
      id: { in: companyIds },
      companyInteractions: { some: { userId } },
    },
    select: { id: true, name: true },
  });
  const nameOf = new Map(rows.map((c) => [c.id, c.name]));
  return [...new Set(companyIds)]
    .flatMap((id) => nameOf.get(id) ?? [])
    .slice(0, SIMILAR_TO_CAP);
}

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
        case "similar_companies": {
          const names = await loadFollowedCompanyNames(
            args.userId,
            submission.companyIds,
          );
          // None of them is on the watchlist any more, so there is nothing to
          // be similar to.
          if (names.length === 0) return { next: { kind: "show_whats_next" } };
          await args.say(
            statusEvent(`Looking for companies like ${joinList(names)}…`),
          );
          return {
            next: {
              kind: "find_companies",
              direction: `More companies like ${joinList(names)}. Those are the companies behind the roles the user just picked out of a role search, so they are the kind of company the user wants to work at: look for others of that kind (what they do, their stage and size) that hire for the same sort of role.`,
            },
          };
        }
        case "done":
          return {
            next: { kind: "show_whats_next" },
            ...(submission.settled > 0 ? { ended: "discovery" as const } : {}),
          };
      }
    },
  };
