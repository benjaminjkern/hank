import { z } from "zod";

import {
  createReminder,
  type ReminderAbout,
} from "@/server/entities/reminders/createReminder";
import {
  resolveCompanyBySlug,
  resolveJobInteractionFromJobSlug,
  resolveOpportunityBySlug,
} from "@/server/entities/resolveBySlug";
import { toolError } from "@/server/platform/agent/toolError";
import { formatEventStamp, parseEventDateTime } from "@/shared/utils/localTime";
import { nowMs } from "@/shared/utils/now";

import { slugLookupError } from "../lib/slugLookupError";

import type { ToolDef } from "../lib/types";

const DAY_MS = 24 * 60 * 60 * 1000;

export const createReminderTool: ToolDef<{
  note: string;
  dueAt: string;
  company?: string;
  job?: string;
  opportunity?: string;
}> = {
  name: "create_reminder",
  affectsViewedState: true,
  description:
    "Set a reminder for something the user wants to come back to on a date ('remind me to follow up Friday', 'check back with Dana next week'). When the day comes it goes to the top of their dashboard and you're told on their next message. NOT for an interview or a recruiter call: log those on the role (log_job_events INTERVIEW_SCHEDULED) or the lead (log_opportunity_events CALL_SCHEDULED), and they come up by themselves a day ahead. Link it to what it's about by passing at most one of `company`, `job`, `opportunity`. Returns the reminder's id.",
  parser: z
    .object({
      note: z
        .string()
        .trim()
        .min(1)
        .describe(
          "What to come back to, as a short line the user will read on their dashboard: 'Follow up with Dana about the SRE role'.",
        ),
      dueAt: z
        .string()
        .describe(
          "When, ISO 8601 in the user's local time. A bare date ('2026-06-14') when they named a day; add the clock time ('2026-06-14T14:00') only when they gave one. Work it out from the # Today block.",
        ),
      company: z.string().optional().describe("Company slug."),
      job: z.string().optional().describe("Role slug."),
      opportunity: z.string().optional().describe("Lead slug."),
    })
    .refine(
      (v) => [v.company, v.job, v.opportunity].filter(Boolean).length <= 1,
      { message: "pass at most one of company, job, opportunity" },
    ),
  async handle({ note, dueAt, company, job, opportunity }, ctx) {
    const due = parseEventDateTime(dueAt, ctx.timeZone);
    if (!due) {
      return toolError(
        "INVALID_INPUT",
        `dueAt is not a valid ISO date: ${dueAt}`,
        "create_reminder:invalid:bad_date",
      );
    }
    // "Today" is a bare date, which is up to a day behind the clock. Anything
    // older is a slipped year or month.
    if (due.getTime() < nowMs() - DAY_MS) {
      return toolError(
        "INVALID_INPUT",
        `${dueAt} is already past, so nothing was set. Check the date against the # Today block and call again.`,
        "create_reminder:invalid:past_date",
      );
    }

    let about: ReminderAbout | null = null;
    let aboutSlug = "";
    if (job) {
      const r = await resolveJobInteractionFromJobSlug(ctx.userId, job);
      if (!r.ok) return slugLookupError(r);
      about = { jobInteractionId: r.value.jobInteractionId };
      aboutSlug = job;
    } else if (opportunity) {
      const r = await resolveOpportunityBySlug(ctx.userId, opportunity);
      if (!r.ok) return slugLookupError(r);
      about = { opportunityId: r.value.id };
      aboutSlug = r.value.slug ?? opportunity;
    } else if (company) {
      const r = await resolveCompanyBySlug(ctx.userId, company);
      if (!r.ok) return slugLookupError(r);
      about = { companyId: r.value.id };
      aboutSlug = r.value.slug;
    }

    const { id } = await createReminder({
      userId: ctx.userId,
      note,
      dueAt: due,
      about,
    });
    return {
      content: `reminder set (id=${id}): "${note}" — due ${formatEventStamp(due, ctx.timeZone)}${aboutSlug ? `, about ${aboutSlug}` : ""}. It shows on their dashboard from then, and you'll be told on their next message. You can't write to them first, so don't say you'll message them.`,
    };
  },
};
