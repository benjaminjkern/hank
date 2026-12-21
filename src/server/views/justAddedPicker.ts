// The just-added card's loaders — one per thing a commit can add. Emitted by the
// role search's commit (the roles it picked) and by the discovery commit and its
// disambiguation tail (the companies that landed). The payload types are
// shared/views/justAddedPicker.ts.

import { prisma } from "@/server/db/prisma";
import type {
  JustAddedCompany,
  JustAddedPickerPayload,
  JustAddedRole,
} from "@/shared/views/justAddedPicker";

// The roles a role search just picked, strongest read first — the order the
// board drew them in.
export async function loadJustAddedRoles(
  userId: string,
  jobIds: string[],
): Promise<Extract<JustAddedPickerPayload, { source: "role_search" }>> {
  if (jobIds.length === 0) return { source: "role_search", roles: [] };
  const rows = await prisma.jobInteraction.findMany({
    where: { userId, jobId: { in: jobIds } },
    orderBy: [
      { matchBucket: { sort: "asc", nulls: "last" } },
      { matchScore: { sort: "desc", nulls: "last" } },
      { job: { title: "asc" } },
    ],
    select: {
      jobId: true,
      job: {
        select: {
          title: true,
          company: {
            select: { id: true, name: true, logoUrl: true, sourceUrl: true },
          },
        },
      },
    },
  });
  // A pick always has a company — the search only saves postings it could
  // place on one — so a row without one has nothing to lead with.
  const roles = rows.flatMap((r): JustAddedRole[] =>
    r.job.company
      ? [
          {
            jobId: r.jobId,
            title: r.job.title,
            companyId: r.job.company.id,
            companyName: r.job.company.name,
            logoUrl: r.job.company.logoUrl,
            sourceUrl: r.job.company.sourceUrl,
          },
        ]
      : [],
  );
  return { source: "role_search", roles };
}

// The companies a discovery round just added, in the order given — the caller
// passes them in the order the list ranked them.
export async function loadJustAddedCompanies(
  companyIds: string[],
  passedCount: number,
): Promise<Extract<JustAddedPickerPayload, { source: "discovery" }>> {
  const rows =
    companyIds.length > 0
      ? await prisma.company.findMany({
          where: { id: { in: companyIds } },
          select: {
            id: true,
            name: true,
            logoUrl: true,
            sourceUrl: true,
            description: true,
          },
        })
      : [];
  const byId = new Map(rows.map((c) => [c.id, c]));
  const companies = companyIds.flatMap((id): JustAddedCompany[] => {
    const c = byId.get(id);
    return c
      ? [
          {
            companyId: c.id,
            name: c.name,
            logoUrl: c.logoUrl,
            sourceUrl: c.sourceUrl,
            description: c.description,
          },
        ]
      : [];
  });
  return { source: "discovery", companies, passedCount };
}
