// Single source of truth for "what has a date put on the user's plate right
// now", across reminders, roles and leads. The dashboard's Now section, the
// what's-next chooser and Hank's prompt all read this one list, so the right
// panel and Hank can't drift on what's due.
//
// None of it depends on the parent company's status: an interview to talk
// through at a CAUGHT_UP or PAUSED company is due all the same, and nothing that
// reads by company status would surface it.
//
// Not here, on purpose:
//   - RESPONDED and WAITING_ON_RESPONSE. The other side moved last or owes the
//     next move, so nothing is due. A role that has waited a long time comes back
//     through the chooser's own quiet-for-a-while tier.
//   - Paused companies and deferred roles. They carry no revisit date and stay
//     parked until revived; a user who wants one back on a day sets a reminder.
//
// See docs/flows.md → "What's due" and docs/lifecycle.md.

import { prisma } from "@/server/db/prisma";
import {
  JobEventType,
  JobInteractionStatus,
  OpportunityStatus,
  type Prisma,
} from "@/server/generated/prisma/client";
import type { DueItem, DueRole, ReminderSubject } from "@/shared/dueItems";
import { nowMs } from "@/shared/utils/now";

// How far ahead a meeting comes up, so there's time to prepare for it. A
// reminder gets none: its date IS when the user asked to hear about it.
const MEETING_LEAD_MS = 24 * 60 * 60 * 1000;

const MAX_PER_KIND = 50;

const DUE_ROLE_SELECT = {
  status: true,
  job: {
    select: {
      id: true,
      slug: true,
      title: true,
      companyName: true,
      company: { select: { name: true, logoUrl: true, sourceUrl: true } },
    },
  },
} satisfies Prisma.JobInteractionSelect;

const DUE_LEAD_SELECT = {
  id: true,
  slug: true,
  label: true,
  status: true,
} satisfies Prisma.OpportunitySelect;

function toDueRole(
  row: Prisma.JobInteractionGetPayload<{ select: typeof DUE_ROLE_SELECT }>,
): DueRole {
  return {
    jobId: row.job.id,
    slug: row.job.slug,
    title: row.job.title,
    status: row.status,
    companyName: row.job.company?.name ?? row.job.companyName,
    logoUrl: row.job.company?.logoUrl ?? null,
    sourceUrl: row.job.company?.sourceUrl ?? null,
  };
}

function toDueLead(
  row: Prisma.OpportunityGetPayload<{ select: typeof DUE_LEAD_SELECT }>,
) {
  return {
    opportunityId: row.id,
    slug: row.slug,
    label: row.label,
    status: row.status,
  };
}

// Oldest first, so what's overdue leads and what's still ahead comes last.
export async function loadDueItems(userId: string): Promise<DueItem[]> {
  const now = nowMs();
  const meetingsUntil = new Date(now + MEETING_LEAD_MS);
  const [reminders, interviews, leads] = await Promise.all([
    prisma.reminder.findMany({
      where: { userId, doneAt: null, dueAt: { lte: new Date(now) } },
      orderBy: { dueAt: "asc" },
      take: MAX_PER_KIND,
      select: {
        id: true,
        note: true,
        dueAt: true,
        company: {
          select: {
            id: true,
            slug: true,
            name: true,
            logoUrl: true,
            sourceUrl: true,
          },
        },
        jobInteraction: { select: DUE_ROLE_SELECT },
        opportunity: { select: DUE_LEAD_SELECT },
      },
    }),
    prisma.jobInteraction.findMany({
      where: {
        userId,
        status: {
          in: [
            JobInteractionStatus.INTERVIEW_SCHEDULED,
            JobInteractionStatus.INTERVIEW_DEBRIEF,
          ],
        },
      },
      orderBy: { updatedAt: "asc" },
      take: MAX_PER_KIND,
      select: {
        ...DUE_ROLE_SELECT,
        updatedAt: true,
        // The latest one is the current round (the same reading
        // flipDueInterviews takes).
        events: {
          where: {
            type: {
              in: [
                JobEventType.INTERVIEW_SCHEDULED,
                JobEventType.INTERVIEW_HAPPENED,
              ],
            },
          },
          orderBy: { occurredAt: "desc" },
          take: 1,
          select: { occurredAt: true },
        },
      },
    }),
    prisma.opportunity.findMany({
      where: {
        userId,
        status: { not: OpportunityStatus.CLOSED },
        nextStepAt: { lte: meetingsUntil },
      },
      orderBy: { nextStepAt: "asc" },
      take: MAX_PER_KIND,
      select: { ...DUE_LEAD_SELECT, nextStepAt: true },
    }),
  ]);

  const items: DueItem[] = [];
  for (const r of reminders) {
    items.push({
      kind: "reminder",
      at: r.dueAt.toISOString(),
      reminderId: r.id,
      note: r.note,
      about: reminderSubject(r),
    });
  }
  for (const ji of interviews) {
    const at = ji.events[0]?.occurredAt;
    if (ji.status === JobInteractionStatus.INTERVIEW_DEBRIEF) {
      items.push({
        kind: "debrief",
        at: (at ?? ji.updatedAt).toISOString(),
        role: toDueRole(ji),
      });
    } else if (at && at <= meetingsUntil) {
      items.push({
        kind: "interview",
        at: at.toISOString(),
        role: toDueRole(ji),
      });
    }
  }
  for (const lead of leads) {
    if (!lead.nextStepAt) continue;
    items.push({
      kind: "next_step",
      at: lead.nextStepAt.toISOString(),
      passed: lead.nextStepAt.getTime() <= now,
      lead: toDueLead(lead),
    });
  }
  return items.sort((a, b) => a.at.localeCompare(b.at));
}

function reminderSubject(r: {
  company: {
    id: string;
    slug: string;
    name: string;
    logoUrl: string | null;
    sourceUrl: string | null;
  } | null;
  jobInteraction: Prisma.JobInteractionGetPayload<{
    select: typeof DUE_ROLE_SELECT;
  }> | null;
  opportunity: Prisma.OpportunityGetPayload<{
    select: typeof DUE_LEAD_SELECT;
  }> | null;
}): ReminderSubject | null {
  if (r.jobInteraction)
    return { kind: "role", role: toDueRole(r.jobInteraction) };
  if (r.opportunity) return { kind: "lead", lead: toDueLead(r.opportunity) };
  if (r.company) {
    const { id, ...company } = r.company;
    return { kind: "company", company: { companyId: id, ...company } };
  }
  return null;
}
