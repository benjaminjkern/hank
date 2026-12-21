// One round of a role search, from titles to saved roles: web-search the job
// boards for postings, keep the ones a reader can look up, confirm each is
// still listed, and save the new, live ones onto the search's board.
//
// Nothing a search engine returned is ever saved as it stands. A posting
// reaches the database only as its board's own reader returned it, so its URL
// is the one a later full read of that board produces, and the row it lands in
// is the row that read would update.

import { prisma } from "@/server/db/prisma";
import { findOrCreateCompaniesByBoard } from "@/server/entities/companies/findOrCreateCompaniesByBoard";
import {
  seedJobInteractions,
  upsertJobRows,
} from "@/server/entities/jobs/upsertScrapedJobs";
import { CompanyStatus } from "@/server/generated/prisma/client";
import type { RunContext } from "@/server/platform/runContext";
import {
  readPostings,
  resolvePostingUrl,
  type PostingRef,
} from "@/server/platform/scrape";
import type { ScrapedJob } from "@/server/platform/scrape/types";
import { runSubAgent } from "@/server/subagents/lib/runSubAgent";
import {
  QUERIES_PER_SEARCH_CALL,
  searchJobPostingsSubAgent,
} from "@/server/subagents/registry/searchJobPostings";
import { chunk } from "@/shared/utils/array";

// The job boards a search covers: one per board type a reader can look a
// single posting up on. Greenhouse serves boards from two hosts, both under
// the one domain.
const BOARD_HOSTS = [
  "greenhouse.io",
  "jobs.lever.co",
  "jobs.ashbyhq.com",
  "myworkdayjobs.com",
  "jobs.smartrecruiters.com",
  "apply.workable.com",
];

// Companies the user has said no to, whose roles a search leaves out: closed
// is a dead end, paused is "not now". Blocked is a board we couldn't read, and
// a posting found another way is exactly what that company was missing.
const RULED_OUT_COMPANY_STATUSES = [CompanyStatus.CLOSED, CompanyStatus.PAUSED];

// One query per title per board: `site:<board> "<title>" <place>`. The exact
// phrase is what keeps a board's other roles out, and the site: operator is
// what keeps aggregators and listing pages out. Places rotate across a title's
// queries rather than multiplying them.
export function buildSearchQueries(
  titles: string[],
  locations: string[],
): string[] {
  return titles.flatMap((title, t) =>
    BOARD_HOSTS.map((host, h) => {
      const place = locations.length
        ? ` ${locations[(t + h) % locations.length]}`
        : "";
      return `site:${host} "${title}"${place}`;
    }),
  );
}

export type SearchRoundResult = {
  // URLs the searches returned.
  resultCount: number;
  // Distinct postings on boards a reader knows, not seen in an earlier round.
  postingCount: number;
  // Of those, still listed.
  liveCount: number;
  // Live postings left out: the user already has them, or their company is
  // one the user ruled out.
  alreadySeen: number;
  ruledOut: number;
  // Saved onto the search's board, ready for the full read.
  saved: number;
  // Every search call failed — nothing to go on, as opposed to nothing found.
  searchFailed: boolean;
};

export async function runSearchRound(
  args: RunContext & {
    jobSearchId: string;
    queries: string[];
    // Posting keys earlier rounds resolved; extended with this round's.
    seenPostings: Set<string>;
    // At most this many are saved — the rest of the full-read budget.
    saveLimit: number;
  },
): Promise<SearchRoundResult> {
  const result: SearchRoundResult = {
    resultCount: 0,
    postingCount: 0,
    liveCount: 0,
    alreadySeen: 0,
    ruledOut: 0,
    saved: 0,
    searchFailed: false,
  };

  // Every call relays a few queries; all of them go at once.
  const calls = await Promise.all(
    chunk(args.queries, QUERIES_PER_SEARCH_CALL).map((queries) =>
      runSubAgent(searchJobPostingsSubAgent, { queries }, args),
    ),
  );
  const urls = calls.flatMap((c) => (c.ok ? c.output.map((r) => r.url) : []));
  result.searchFailed = calls.every((c) => !c.ok);
  result.resultCount = urls.length;

  const refs: PostingRef[] = [];
  for (const url of urls) {
    const ref = resolvePostingUrl(url);
    if (!ref) continue;
    const key = `${ref.provider}:${ref.boardUrl.toLowerCase()}:${ref.postingId}`;
    if (args.seenPostings.has(key)) continue;
    args.seenPostings.add(key);
    refs.push(ref);
  }
  result.postingCount = refs.length;
  if (refs.length === 0) return result;

  const reads = await readPostings(refs, { signal: args.signal });
  // Back in the order the search ranked them (reads come back grouped by
  // board), so the search decides what the read budget goes to. Two links to
  // one posting read to one sourceUrl; the first stays.
  const rank = new Map(refs.map((ref, i) => [ref, i]));
  const live: Array<{ ref: PostingRef; job: ScrapedJob; companyName: string }> =
    [];
  const liveUrls = new Set<string>();
  for (const { ref, read } of [...reads].sort(
    (a, b) => (rank.get(a.ref) ?? 0) - (rank.get(b.ref) ?? 0),
  )) {
    if (read.status !== "live" || liveUrls.has(read.job.sourceUrl)) continue;
    liveUrls.add(read.job.sourceUrl);
    live.push({ ref, job: read.job, companyName: read.companyName });
  }
  result.liveCount = live.length;
  if (live.length === 0) return result;

  const sourceUrls = live.map((p) => p.job.sourceUrl);
  const [seenRows, existingJobs] = await Promise.all([
    prisma.jobInteraction.findMany({
      where: { userId: args.userId, job: { sourceUrl: { in: sourceUrls } } },
      select: { job: { select: { sourceUrl: true } } },
    }),
    prisma.job.findMany({
      where: { sourceUrl: { in: sourceUrls } },
      select: {
        sourceUrl: true,
        companyId: true,
        company: { select: { slug: true, name: true } },
      },
    }),
  ]);
  const seen = new Set(seenRows.map((r) => r.job.sourceUrl));
  const fresh = live.filter((p) => !seen.has(p.job.sourceUrl));
  result.alreadySeen = live.length - fresh.length;

  // A posting already on file stays with the company it has; only the rest
  // need a company found or made for their board.
  const existingByUrl = new Map(existingJobs.map((j) => [j.sourceUrl, j]));
  const boardCompanies = await findOrCreateCompaniesByBoard(
    fresh
      .filter((p) => !existingByUrl.get(p.job.sourceUrl)?.companyId)
      .map((p) => ({ boardUrl: p.ref.boardUrl, name: p.companyName })),
  );
  const placed = fresh.flatMap((p) => {
    const existing = existingByUrl.get(p.job.sourceUrl);
    if (existing?.companyId) {
      return [
        {
          ...p,
          companyId: existing.companyId,
          companySlug: existing.company?.slug ?? null,
          companyName: existing.company?.name ?? p.companyName,
        },
      ];
    }
    const company = boardCompanies.get(p.ref.boardUrl);
    return company
      ? [
          {
            ...p,
            companyId: company.id,
            companySlug: company.slug,
            companyName: company.name,
          },
        ]
      : [];
  });

  const ruledOut = new Set(
    (
      await prisma.companyInteraction.findMany({
        where: {
          userId: args.userId,
          companyId: { in: [...new Set(placed.map((p) => p.companyId))] },
          status: { in: RULED_OUT_COMPANY_STATUSES },
        },
        select: { companyId: true },
      })
    ).map((c) => c.companyId),
  );
  const toSave = placed.filter((p) => !ruledOut.has(p.companyId));
  result.ruledOut = placed.length - toSave.length;
  // Only roles about to be read get a row: anything past the budget is left as
  // the URL it was, for a later search to find again.
  const saving = toSave.slice(0, Math.max(0, args.saveLimit));
  if (saving.length === 0) return result;

  const upserted = await upsertJobRows({
    jobs: saving.map((p) => ({
      job: p.job,
      companyId: p.companyId,
      companySlug: p.companySlug,
      companyName: p.companyName,
    })),
    seenAt: new Date(),
  });
  if (!upserted.ok) return result;
  const seeded = await seedJobInteractions({
    userId: args.userId,
    jobIds: [...upserted.bySourceUrl.values()].map((r) => r.id),
    jobSearchId: args.jobSearchId,
  });
  result.saved = seeded.length;
  return result;
}
