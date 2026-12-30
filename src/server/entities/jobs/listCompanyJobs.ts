// Per-company job listing — the query behind the list_jobs tool. No default
// status filter: omitting `statuses` lists every status, so a lookup never
// misses a closed/deferred role.
//
// Windowed rather than paged: which window, and how the "more pages" line
// reads, belong to the channel asking — see tools/lib/paginate.ts.

import { prisma } from "@/server/db/prisma";
import {
  JobInteractionStatus,
  type JobCloseReason,
  type Prisma,
} from "@/server/generated/prisma/client";

// Roles with nothing left to do on them. Listed after everything else, so a
// long board's first page is what the user still has going.
const ENDED_STATUSES: JobInteractionStatus[] = [
  JobInteractionStatus.CLOSED,
  JobInteractionStatus.REJECTED,
  JobInteractionStatus.DELISTED,
];

export type CompanyJobRow = {
  status: JobInteractionStatus;
  closeReason: JobCloseReason | null;
  jobId: string;
  jobSlug: string | null;
  jobTitle: string;
};

export function companyJobsQuery(args: {
  userId: string;
  companyId: string;
  titleFilter?: string;
  statuses?: JobInteractionStatus[];
}) {
  const where: Prisma.JobInteractionWhereInput = {
    userId: args.userId,
    ...(args.statuses && args.statuses.length > 0
      ? { status: { in: args.statuses } }
      : {}),
    job: {
      companyId: args.companyId,
      ...(args.titleFilter
        ? { title: { contains: args.titleFilter, mode: "insensitive" } }
        : {}),
    },
  };
  const openWhere = { AND: [where, { status: { notIn: ENDED_STATUSES } }] };
  const endedWhere = { AND: [where, { status: { in: ENDED_STATUSES } }] };
  const readWindow = (
    windowWhere: Prisma.JobInteractionWhereInput,
    window: { skip: number; take: number },
  ) =>
    prisma.jobInteraction.findMany({
      where: windowWhere,
      include: { job: { select: { id: true, slug: true, title: true } } },
      // Stable order so paging forward doesn't skip/repeat rows on equal
      // updatedAt: most-recently-updated first, tiebroken by id.
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      ...window,
    });
  return {
    count: () => prisma.jobInteraction.count({ where }),
    // How the whole result divides, not just the page: what a reader of page 1
    // needs to know about the rest.
    statusCounts: async (): Promise<
      { status: JobInteractionStatus; count: number }[]
    > => {
      const groups = await prisma.jobInteraction.groupBy({
        by: ["status"],
        where,
        _count: { _all: true },
        orderBy: { status: "asc" },
      });
      return groups.map((g) => ({ status: g.status, count: g._count._all }));
    },
    rows: async ({
      skip,
      take,
    }: {
      skip: number;
      take: number;
    }): Promise<CompanyJobRow[]> => {
      const [openCount, open] = await Promise.all([
        prisma.jobInteraction.count({ where: openWhere }),
        readWindow(openWhere, { skip, take }),
      ]);
      const ended =
        open.length < take
          ? await readWindow(endedWhere, {
              skip: Math.max(0, skip - openCount),
              take: take - open.length,
            })
          : [];
      return [...open, ...ended].map((r) => ({
        status: r.status,
        closeReason: r.closeReason,
        jobId: r.job.id,
        jobSlug: r.job.slug,
        jobTitle: r.job.title,
      }));
    },
  };
}
