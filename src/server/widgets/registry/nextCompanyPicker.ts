// The between-things chooser's answer. Per pick:
//   - "company" → walk it (startOnCompany: NEW/PAUSED → READY, a PAUSED pick
//     being a revive; a company whose board nobody has read goes straight to the
//     roles waiting there).
//   - "opportunity" → put the lead on screen.
//   - "job" → a role with something to do on it: open it with the matching
//     opener.
//   - "reminder" → put what it's about on screen; Hank takes it from the note.
//   - "add_companies" → Hank asks what they're after; he grows the watchlist via
//     find_companies / create_companies once they say.
//   - "find_roles" → Hank starts a role search (find_jobs), asking first only
//     when the profile doesn't say what role they want.
//
// Typed equivalents: company_walkthrough, work_on_job, find_companies, find_jobs.

import { sayUiEvents, statusEvent } from "@/server/contracts";
import type { StepArgs, StepOutcome } from "@/server/contracts";
import { prisma } from "@/server/db/prisma";
import { JobInteractionStatus } from "@/server/generated/prisma/client";
import { buildShowEvents } from "@/server/panels/showEvents";
import { formatFocusRefToken } from "@/shared/focusRefToken";

import {
  parseNextCompanyPickerSubmission,
  type NextCompanyPickerSubmission,
} from "../parse";
import { startOnCompany, startOnRole } from "../startWork";

import type { WidgetAnswerDef } from "./types";

// Asking beats guessing here: a search run off the profile alone comes back
// adjacent to what they already track, and correcting it costs a whole round.
const ADD_COMPANIES_NUDGE =
  "(They want to add companies to their watchlist but haven't said what kind. Ask what they're after — sector, stage, the shape of the role — or whether they already have names in mind. Don't search yet.)";

// The profile already holds the role, the place and the floor (the search bar
// gates the chooser), so a search can run off it — Hank says in one line what
// he'll look for, which is the user's chance to steer.
const FIND_ROLES_NUDGE =
  "(They want to look at roles rather than pick companies. If their profile says what role they're after, say in one line what you'll look for and call find_jobs with that as the direction — they can steer once the roles are up. If it doesn't, ask what roles they want first.)";

export const nextCompanyPickerAnswer: WidgetAnswerDef<NextCompanyPickerSubmission> =
  {
    parse: parseNextCompanyPickerSubmission,
    answer: async (submission, args): Promise<StepOutcome> => {
      switch (submission.choice) {
        case "company":
          return await startOnCompany(args, submission.companyId);
        case "opportunity":
          return await startOnOpportunity(args, submission.opportunityId);
        case "job":
          return await startOnOwedRole(args, submission.jobId);
        case "reminder":
          return await startOnReminder(args, submission.reminderId);
        case "find_roles":
          return { next: { kind: "hank", nudge: FIND_ROLES_NUDGE } };
        case "add_companies":
          // Nothing to dispatch on. Hank opens instead of a canned line, because
          // the useful question here depends on what they've been looking at
          // ("more early-stage infra like last time?"), which a fixed string
          // can't ask.
          return { next: { kind: "hank", nudge: ADD_COMPANIES_NUDGE } };
      }
    },
  };

async function startOnOpportunity(
  args: StepArgs,
  opportunityId: string,
): Promise<StepOutcome> {
  const opp = await prisma.opportunity.findUnique({
    where: { id: opportunityId },
    select: { label: true, userId: true },
  });
  if (!opp || opp.userId !== args.userId) {
    await args.say(
      statusEvent(
        "That opportunity isn't available anymore — let me re-check.",
      ),
    );
    return { next: { kind: "show_whats_next" } };
  }
  await args.say(
    statusEvent(
      `Picking up ${formatFocusRefToken("opportunity", opportunityId, opp.label)}.`,
    ),
  );
  await sayUiEvents(
    args.say,
    (await buildShowEvents(args.userId, { opportunityId })).events,
  );
  return { next: { kind: "opportunity", opportunityId } };
}

// Hank opens this one: what to do about a reminder depends on what it says,
// which no fixed line can cover. He's told which it is by its id in the due
// block he already has.
async function startOnReminder(
  args: StepArgs,
  reminderId: string,
): Promise<StepOutcome> {
  const reminder = await prisma.reminder.findFirst({
    where: { id: reminderId, userId: args.userId, doneAt: null },
    select: {
      note: true,
      companyId: true,
      opportunityId: true,
      jobInteraction: { select: { jobId: true } },
    },
  });
  if (!reminder) {
    await args.say(
      statusEvent("That reminder's already done — let me re-check."),
    );
    return { next: { kind: "show_whats_next" } };
  }
  const { companyId, opportunityId } = reminder;
  const jobId = reminder.jobInteraction?.jobId;
  if (companyId || opportunityId || jobId) {
    await sayUiEvents(
      args.say,
      (await buildShowEvents(args.userId, { companyId, opportunityId, jobId }))
        .events,
    );
  }
  return {
    next: {
      kind: "hank",
      nudge: `(They picked their reminder "${reminder.note}" (id=${reminderId}) to deal with now. Open on it: do it if it's yours to do, otherwise help them with it.)`,
    },
  };
}

// A role row on the picker has something specific to do on it — an interview to
// prepare for or debrief, an offer, a quiet application worth a nudge — so the
// opener asks about that, and the message ends there: Hank runs the conversation
// from their reply. The role's status is left alone: the conversation is the
// point, not a transition. Any other status (a row that changed since the picker
// rendered) just works the role.
async function startOnOwedRole(
  args: StepArgs,
  jobId: string,
): Promise<StepOutcome> {
  const ji = await prisma.jobInteraction.findUnique({
    where: { userId_jobId: { userId: args.userId, jobId } },
    select: {
      status: true,
      job: {
        select: {
          title: true,
          companyName: true,
          company: { select: { name: true } },
        },
      },
    },
  });
  if (!ji) {
    // Race: the job/JobInteraction vanished between render and submit.
    await args.say(
      statusEvent("That role isn't available anymore — let me re-check."),
    );
    return { next: { kind: "show_whats_next" } };
  }
  const where = ji.job.company?.name ?? ji.job.companyName;
  const at = where ? ` at ${where}` : "";
  const roleChip = formatFocusRefToken("job", jobId, ji.job.title);
  const opener =
    ji.status === JobInteractionStatus.INTERVIEW_SCHEDULED
      ? `Your ${roleChip} interview${at} is coming up — want to prepare for it together?`
      : ji.status === JobInteractionStatus.INTERVIEW_DEBRIEF
        ? `Let's debrief your ${roleChip} interview${at} — how did it go?`
        : ji.status === JobInteractionStatus.OFFERED
          ? `Let's talk through your offer for ${roleChip}${at}.`
          : ji.status === JobInteractionStatus.WAITING_ON_RESPONSE
            ? `It's been quiet on ${roleChip}${at} since the interview — want to follow up with them?`
            : null;
  if (!opener) return await startOnRole(args, jobId);
  await args.say(statusEvent(opener));
  await sayUiEvents(
    args.say,
    (await buildShowEvents(args.userId, { jobId })).events,
  );
  return {};
}
