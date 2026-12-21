// The company detail page's loader. The payload type is
// shared/views/getFocusedCompany.ts.

import { prisma } from "@/server/db/prisma";
import { flipDueInterviewsToDebrief } from "@/server/entities/jobs/flipDueInterviews";
import {
  boardScopeWhere,
  onBoardWhere,
} from "@/server/entities/jobs/shortlistPool";
import { CONTACT_SELECT } from "@/server/views/contactView";
import { companyLogoUrl } from "@/shared/companyLogo";
import { companyScope } from "@/shared/shortlistBoardScope";
import type { FocusedCompanyView } from "@/shared/views/getFocusedCompany";

// Cap on events returned for the company timeline. The UI shows a preview
// (~5) with a "Show X more" toggle that expands to the full set returned
// here. 50 is well above the typical company event count in v0; companies
// with more history can extend later.
const RECENT_EVENTS_LIMIT = 50;

// JobEvent types the per-job loader still needs — NOT for the company feed
// (that reads CompanyEvent now), but to date job rows: APPLIED → appliedAt,
// CLOSED/REJECTED/WITHDRAWN → closedAt. Everything else is off the per-job read.
const JOB_DATING_EVENT_TYPES = [
  "APPLIED",
  "CLOSED",
  "REJECTED",
  "WITHDRAWN",
] as const;

// Event types that mark a role ending — used to date a terminal CLOSED/REJECTED
// row (a withdrawal logs a WITHDRAWN event but lands as CLOSED). DELISTED is
// dated off Job.closedAt instead: that's the global takedown date, and the
// authority over the per-user event.
const TERMINAL_EVENT_TYPES = new Set<string>([
  "CLOSED",
  "REJECTED",
  "WITHDRAWN",
]);

export async function getFocusedCompanyView(
  userId: string,
  companyId: string,
): Promise<FocusedCompanyView | null> {
  // Lazy-flip any due interview rows before reading so the company timeline
  // and job-status pills reflect "user owes a debrief" when the interview
  // date has passed.
  await flipDueInterviewsToDebrief();
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: {
      id: true,
      name: true,
      slug: true,
      sourceUrl: true,
      logoUrl: true,
      description: true,
      companyInteractions: {
        where: { userId },
        select: {
          status: true,
          closeReason: true,
          closeNote: true,
          pauseReason: true,
          pauseNote: true,
          blockReason: true,
          blockNote: true,
          lastScrapedJobsAt: true,
        },
        take: 1,
      },
      // Contact is user-scoped even though it hangs off the global Company, so
      // this relation needs its own userId filter.
      contacts: {
        where: { userId },
        orderBy: { name: "asc" },
        select: CONTACT_SELECT,
      },
      jobs: {
        select: {
          id: true,
          title: true,
          sourceUrl: true,
          closedAt: true,
          jobInteractions: {
            where: { userId },
            select: {
              id: true,
              status: true,
              closeReason: true,
              closeNote: true,
              deferReason: true,
              deferNote: true,
              updatedAt: true,
              events: {
                where: { type: { in: [...JOB_DATING_EVENT_TYPES] } },
                orderBy: { occurredAt: "desc" },
                take: RECENT_EVENTS_LIMIT,
                select: {
                  id: true,
                  type: true,
                  occurredAt: true,
                  notes: true,
                },
              },
            },
            take: 1,
          },
        },
      },
    },
  });
  if (!company) return null;

  const jobs = company.jobs
    .filter((j) => j.jobInteractions[0])
    .map((j) => {
      const i = j.jobInteractions[0];
      // Application date for an APPLIED job aging without a response. Events are
      // ordered occurredAt-desc, so the first APPLIED is the latest one. Only
      // meaningful while the job is still in APPLIED (a reply moves it on).
      const appliedAt =
        i.status === "APPLIED"
          ? (i.events
              .find((e) => e.type === "APPLIED")
              ?.occurredAt.toISOString() ?? null)
          : null;
      // When the role ended. DELISTED has no event — the posting-gone date
      // lives on Job.closedAt. CLOSED/REJECTED (incl. withdrawals, which log a
      // WITHDRAWN event) take the latest terminal event's date.
      const closedAt =
        i.status === "DELISTED"
          ? (j.closedAt?.toISOString() ?? null)
          : i.status === "CLOSED" || i.status === "REJECTED"
            ? (i.events
                .find((e) => TERMINAL_EVENT_TYPES.has(e.type))
                ?.occurredAt.toISOString() ?? null)
            : null;
      return {
        jobId: j.id,
        jobInteractionId: i.id,
        title: j.title,
        sourceUrl: j.sourceUrl,
        status: i.status,
        closeReason: i.closeReason ?? null,
        closeNote: i.closeNote ?? null,
        deferReason: i.deferReason ?? null,
        deferNote: i.deferNote ?? null,
        updatedAt: i.updatedAt.toISOString(),
        appliedAt,
        closedAt,
      };
    });

  // The company timeline is now first-class: read the CompanyEvent feed directly
  // (batch summaries + per-role milestones + status changes), not a flatten of
  // every job's JobEvents. jobTitle is a stored snapshot, so no join.
  const recentEvents = (
    await prisma.companyEvent.findMany({
      where: { userId, companyId },
      orderBy: { occurredAt: "desc" },
      take: RECENT_EVENTS_LIMIT,
      select: {
        id: true,
        type: true,
        occurredAt: true,
        notes: true,
        jobId: true,
        jobTitle: true,
      },
    })
  ).map((e) => ({
    id: e.id,
    type: e.type,
    occurredAt: e.occurredAt.toISOString(),
    notes: e.notes,
    jobId: e.jobId,
    jobTitle: e.jobTitle,
  }));

  // Authoritative total (independent of the take-cap) for the "Show X more"
  // toggle.
  const recentEventsTotal = await prisma.companyEvent.count({
    where: { userId, companyId },
  });

  const lastActivityAt = recentEvents[0]?.occurredAt ?? null;

  // Whether a shortlist proposal is on the table — the page links to the board
  // only while there's something to decide there.
  const shortlistBoardOpen =
    (await prisma.jobInteraction.count({
      where: {
        userId,
        ...boardScopeWhere(companyScope(companyId)),
        ...onBoardWhere(),
      },
    })) > 0;

  const note = await prisma.memoryNote.findUnique({
    where: { userId_path: { userId, path: `companies/${company.slug}.md` } },
    select: { content: true },
  });

  const companyInteraction = company.companyInteractions[0];

  return {
    id: company.id,
    name: company.name,
    slug: company.slug,
    sourceUrl: company.sourceUrl,
    description: company.description,
    status: companyInteraction?.status ?? "NEW",
    closeReason: companyInteraction?.closeReason ?? null,
    closeNote: companyInteraction?.closeNote ?? null,
    pauseReason: companyInteraction?.pauseReason ?? null,
    pauseNote: companyInteraction?.pauseNote ?? null,
    blockReason: companyInteraction?.blockReason ?? null,
    blockNote: companyInteraction?.blockNote ?? null,
    logoUrl: companyLogoUrl(company.sourceUrl, company.logoUrl),
    jobs,
    recentEvents,
    recentEventsTotal,
    memoryNote: note?.content ?? null,
    contacts: company.contacts,
    lastActivityAt,
    lastScrapedJobsAt:
      companyInteraction?.lastScrapedJobsAt?.toISOString() ?? null,
    shortlistBoardOpen,
  };
}
