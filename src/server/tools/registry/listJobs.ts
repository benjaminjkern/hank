import { z } from "zod";

import { prisma } from "@/server/db/prisma";
import {
  findJobsByLink,
  formatLinkedJob,
} from "@/server/entities/jobs/findJobsByLink";
import { companyJobsQuery } from "@/server/entities/jobs/listCompanyJobs";
import { resolveCompanyBySlug } from "@/server/entities/resolveBySlug";
import { JobInteractionStatus } from "@/server/generated/prisma/client";
import { toolError } from "@/server/platform/agent/toolError";
import { normalizeUrlInput } from "@/shared/utils/url";

import {
  paginate,
  isPastLastPage,
  pastLastPageMessage,
  pageFooter,
} from "../lib/paginate";
import { slugLookupError } from "../lib/slugLookupError";

import type { ToolDef } from "../lib/types";

const ALL_JOB_INTERACTION_STATUSES = Object.values(JobInteractionStatus) as [
  JobInteractionStatus,
  ...JobInteractionStatus[],
];

export const listJobsTool: ToolDef<{
  company?: string;
  links?: string[];
  name?: string;
  status?: JobInteractionStatus[];
  page?: number;
}> = {
  name: "list_jobs",
  description:
    "Look up roles already on file, one of two ways. (1) `company` (the company slug): the user's roles there, optionally filtered by title substring and current status. Per-company so output stays compact; for a watchlist-wide view, use list_companies and pick one. Status filter is an array; defaults to EVERY status (CLOSED + DELISTED included) — pass e.g. [\"SHORTLISTED\"] or [\"APPLIED\"] to narrow. Returns how many roles sit at each status, then each role's slug, title, and status, ones still open first. Results are paginated, 30 per page; pass `page` (1-indexed) for more, and never describe page 1 as everything when the counts say there's more. If the header says the board was only partly read, a role that isn't listed may still be posted: say so rather than calling this the full board. Use for 'what's open at Stripe?' / 'what did I shortlist here?' / 'show me the applied ones'. (2) `links`: posting links the user pasted. Says which role each one already is, where it stands and why it was passed on, or that it isn't on file (create_jobs can add it). Do this before asking the user what a pasted link is.",
  parser: z.object({
    company: z
      .string()
      .optional()
      .describe(
        "Company slug (e.g. 'stripe'). Required unless `links` is given.",
      ),
    links: z
      .array(z.string().transform(normalizeUrlInput))
      .min(1)
      .optional()
      .describe(
        "Links to individual postings, exactly as the user gave them. All of them in one call. Every other parameter is ignored.",
      ),
    name: z
      .string()
      .optional()
      .describe("Optional case-insensitive substring filter on the job title."),
    status: z
      .array(z.enum(ALL_JOB_INTERACTION_STATUSES))
      .optional()
      .describe(
        "Optional array of JobInteractionStatus values to NARROW to. Omit to include every status (the default).",
      ),
    page: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "1-indexed page number (default 1). 30 roles per page: roles still open first, then closed, rejected and delisted ones, most-recently-updated first within each. If the footer says more pages exist, pass page:N+1 for the next.",
      ),
  }),
  async handle({ company: companySlug, links, name, status, page }, ctx) {
    if (links) {
      const found = await findJobsByLink(ctx.userId, links);
      return {
        content: links
          .map((link) => {
            const job = found.get(link);
            return job
              ? `${link}\n${formatLinkedJob(job)}`
              : `${link}\n- not on file`;
          })
          .join("\n"),
      };
    }
    if (!companySlug) {
      return toolError(
        "AMBIGUOUS_INPUT",
        "list_jobs needs a `company` slug, or `links` to look up.",
        "list_jobs:ambiguous:no_company_or_links",
      );
    }
    const companyResolved = await resolveCompanyBySlug(ctx.userId, companySlug);
    if (!companyResolved.ok) {
      return slugLookupError(companyResolved, { source: "list_jobs" });
    }
    const query = companyJobsQuery({
      userId: ctx.userId,
      companyId: companyResolved.value.id,
      titleFilter: name,
      statuses: status,
    });
    const [p, statusCounts, board] = await Promise.all([
      paginate(page, query),
      query.statusCounts(),
      prisma.company.findUnique({
        where: { id: companyResolved.value.id },
        select: { partialBoardCount: true },
      }),
    ]);
    const { rows, total } = p;
    const partial = describePartialBoard(board?.partialBoardCount ?? null);
    if (total === 0) {
      const filterDesc = [
        `company=${companyResolved.value.slug}`,
        name ? `title~"${name}"` : null,
        status && status.length > 0 ? `status in [${status.join(", ")}]` : null,
      ]
        .filter(Boolean)
        .join(", ");
      return { content: `(no jobs match ${filterDesc})${partial}` };
    }
    if (isPastLastPage(p)) {
      return { content: pastLastPageMessage(p, "jobs") };
    }
    const lines = rows.map((r) => {
      const statusCol = r.closeReason
        ? `${r.status}:${r.closeReason}`
        : r.status;
      return `${statusCol}\t${r.jobTitle}\t(${r.jobSlug ?? r.jobId})`;
    });
    const counts = statusCounts.map((c) => `${c.count} ${c.status}`).join(", ");
    const header = `${total} job${total === 1 ? "" : "s"} at ${companyResolved.value.name} (${counts}):${partial}`;
    return {
      content: `${header}\n${lines.join("\n")}${pageFooter(p, "jobs")}`,
    };
  },
};

function describePartialBoard(partialBoardCount: number | null): string {
  if (partialBoardCount === null) return "";
  return ` PARTIAL — their board has more roles than the ${partialBoardCount} the last read returned, and a new read starts from the top again, so it doesn't reach the rest.`;
}
