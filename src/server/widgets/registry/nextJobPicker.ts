// The company walkthrough's role picker. Two answers:
//   - "pick": work the chosen role (startOnRole). A DEFERRED pick revives to
//     SHORTLISTED in the same write — "I want to look at this now" puts the role
//     back in play, matching the company-side pause revive. Typed equivalent:
//     work_on_job, which makes the same write.
//   - "caught_up": land the company's engagement tail (IN_FLIGHT / IN_PROCESS
//     if applications went out this round, else CAUGHT_UP), then the chooser.
//     Typed equivalent: caught_up_company.

import type { StepOutcome } from "@/server/contracts";
import { prisma } from "@/server/db/prisma";
import { caughtUpCompany } from "@/server/entities/companies/setCompanyAside";
import { buildShowEvents } from "@/server/panels/showEvents";
import { narrateCompanyCaughtUp } from "@/server/procedures/registry/companyWalkthrough/narration";
import { sayStateChange } from "@/server/procedures/registry/companyWalkthrough/sayStateChange";

import { parseWidgetSubmission } from "../parse";
import { startOnRole } from "../startWork";

import type { WidgetAnswerDef } from "./types";

type NextJobPickerAnswer = { kind: "next_job_picker"; companyId: string } & (
  { choice: "pick"; jobId: string } | { choice: "caught_up" }
);

export const nextJobPickerAnswer: WidgetAnswerDef<NextJobPickerAnswer> = {
  parse: (message) => {
    const s = parseWidgetSubmission(message);
    return s?.kind === "next_job_picker" ? s : null;
  },
  answer: async (submission, args): Promise<StepOutcome> => {
    if (submission.choice === "caught_up") {
      const { status } = await caughtUpCompany({
        userId: args.userId,
        companyId: submission.companyId,
        derive: true,
      });
      const company = await prisma.company.findUnique({
        where: { id: submission.companyId },
        select: { name: true },
      });
      await sayStateChange(
        args.say,
        narrateCompanyCaughtUp({
          companyId: submission.companyId,
          companyName: company?.name ?? null,
          status,
        }),
        (await buildShowEvents(args.userId)).events,
      );
      return { next: { kind: "show_whats_next" }, ended: "company" };
    }

    return await startOnRole(args, submission.jobId);
  },
};
