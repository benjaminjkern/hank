import { z } from "zod";

import { prisma } from "@/server/db/prisma";
import { formatEventStamp } from "@/shared/utils/localTime";

import {
  isPastLastPage,
  pageFooter,
  paginate,
  pastLastPageMessage,
} from "../lib/paginate";

import type { ToolDef } from "../lib/types";

export const listRemindersTool: ToolDef<{ page?: number }> = {
  name: "list_reminders",
  description:
    "List the user's open reminders, soonest first, including the ones that aren't due yet. Each row shows the reminder's id, which update_reminder takes. Use it when they ask what they have coming up, or when something just made a reminder pointless (they heard back, the role closed) and it should be finished early. Interviews and recruiter calls aren't here: they're on the role or the lead.",
  parser: z.object({
    page: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("1-indexed page number (default 1). 30 reminders per page."),
  }),
  async handle({ page }, ctx) {
    const where = { userId: ctx.userId, doneAt: null };
    const p = await paginate(page, {
      count: () => prisma.reminder.count({ where }),
      rows: ({ skip, take }) =>
        prisma.reminder.findMany({
          where,
          orderBy: [{ dueAt: "asc" }, { id: "asc" }],
          skip,
          take,
          select: {
            id: true,
            note: true,
            dueAt: true,
            company: { select: { slug: true } },
            jobInteraction: {
              select: { job: { select: { id: true, slug: true } } },
            },
            opportunity: { select: { id: true, slug: true } },
          },
        }),
    });
    if (p.total === 0) return { content: "(no open reminders)" };
    if (isPastLastPage(p)) {
      return { content: pastLastPageMessage(p, "reminders") };
    }
    const lines = p.rows.map((r) => {
      const job = r.jobInteraction?.job;
      const about =
        r.company?.slug ??
        (job
          ? (job.slug ?? job.id)
          : (r.opportunity?.slug ?? r.opportunity?.id));
      return `id=${r.id}\t${formatEventStamp(r.dueAt, ctx.timeZone)}\t${r.note}${about ? ` (about ${about})` : ""}`;
    });
    return { content: lines.join("\n") + pageFooter(p, "reminders") };
  },
};
