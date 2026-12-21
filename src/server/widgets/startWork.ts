// Starting on something the user picked from a card: a role, or a company. The
// answer behind every picker row that leads somewhere — the what's-next picker,
// a company's role picker, and the just-added card — so a role or a company
// picked from any of them lands in the same place.

import { sayUiEvents, statusEvent } from "@/server/contracts";
import type { StepArgs, StepOutcome } from "@/server/contracts";
import { prisma } from "@/server/db/prisma";
import { companyStatusFields } from "@/server/entities/companies/companyStatusFields";
import { WORKABLE_STATUSES } from "@/server/entities/jobs/jobInteractionInputs";
import { promoteJobForWork } from "@/server/entities/jobs/setJobAside";
import { boardScopeWhere } from "@/server/entities/jobs/shortlistPool";
import { CompanyStatus } from "@/server/generated/prisma/client";
import { buildShowEvents } from "@/server/panels/showEvents";
import { formatFocusRefToken } from "@/shared/focusRefToken";
import { companyScope } from "@/shared/shortlistBoardScope";

// Work one role: a role that hasn't reached its application yet is put back in
// play (a DEFERRED one revives), the panel opens on it, and the application
// work starts. Typed equivalent: work_on_job, which makes the same write.
export async function startOnRole(
  args: StepArgs,
  jobId: string,
): Promise<StepOutcome> {
  const ji = await prisma.jobInteraction.findFirst({
    where: { userId: args.userId, jobId },
    select: {
      job: { select: { title: true, company: { select: { name: true } } } },
    },
  });
  // Stale click — the role is gone (admin-deleted, or the card outlived a
  // status change). Re-render the picker against current data.
  if (!ji) return { next: { kind: "show_whats_next" } };

  await promoteJobForWork({ userId: args.userId, jobId });
  await sayUiEvents(
    args.say,
    (await buildShowEvents(args.userId, { jobId })).events,
  );
  const at = ji.job.company ? ` at ${ji.job.company.name}` : "";
  await args.say(
    statusEvent(
      `Working on ${formatFocusRefToken("job", jobId, ji.job.title)}${at}.`,
    ),
  );
  return { next: { kind: "work_on_job", jobId, freshEntry: true } };
}

// Walk one company. Picking it is the user saying where to look, not progress
// through it, so only a company that hasn't started (NEW) or was paused moves —
// to READY, which for a paused one is the revive — and every status after that
// is the walkthrough's to write.
//
// A company whose board nobody has read but that already has roles waiting —
// what a role search leaves behind — goes to those roles instead of reading its
// board: the user is here for the role they picked, and a board read would run a
// whole round first. One role opens directly; several open the company's role
// picker (the walkthrough, minus the board read). Once those are worked, the
// next visit reads the board as usual.
export async function startOnCompany(
  args: StepArgs,
  companyId: string,
): Promise<StepOutcome> {
  const ci = await prisma.companyInteraction.findUnique({
    where: { userId_companyId: { userId: args.userId, companyId } },
    select: {
      status: true,
      lastScrapedJobsAt: true,
      company: { select: { name: true } },
    },
  });
  if (!ci) {
    // Race: the company left the watchlist between render and click.
    await args.say(
      statusEvent("That company isn't available anymore — let me re-check."),
    );
    return { next: { kind: "show_whats_next" } };
  }
  if (ci.status === CompanyStatus.NEW || ci.status === CompanyStatus.PAUSED) {
    await prisma.companyInteraction.update({
      where: { userId_companyId: { userId: args.userId, companyId } },
      data: companyStatusFields({ status: CompanyStatus.READY }),
    });
  }

  const waiting =
    ci.lastScrapedJobsAt === null
      ? await prisma.jobInteraction.findMany({
          where: {
            userId: args.userId,
            ...boardScopeWhere(companyScope(companyId)),
            status: { in: WORKABLE_STATUSES },
          },
          select: { jobId: true },
          take: 2,
        })
      : [];
  if (waiting.length === 1) return await startOnRole(args, waiting[0].jobId);

  await args.say(
    statusEvent(
      `Picking up ${formatFocusRefToken("company", companyId, ci.company.name)}.`,
    ),
  );
  await sayUiEvents(
    args.say,
    (await buildShowEvents(args.userId, { companyId })).events,
  );
  return {
    next: {
      kind: "company_walkthrough",
      companyId,
      ...(waiting.length > 1 ? { continuation: true as const } : {}),
    },
  };
}
