// A role search's own record: what was asked, which titles it searched, and
// how far down the funnel each stage got. Its roles point back at it
// (JobInteraction.jobSearchId) until a commit picks or closes them — a held
// role keeps pointing at it, waiting for the next search; the record outlives
// all of that, as the measure of what searching yields.

import { prisma } from "@/server/db/prisma";

export type JobSearchYield = {
  // URLs the web searches returned.
  resultCount: number;
  // Of those, distinct postings on a board a reader knows.
  postingCount: number;
  // Of those, still listed on their board.
  liveCount: number;
  // Of those, kept by the full read.
  matchedCount: number;
};

export async function createJobSearch(args: {
  userId: string;
  sessionId?: string;
  direction: string;
}): Promise<string> {
  const row = await prisma.jobSearch.create({
    data: {
      userId: args.userId,
      sessionId: args.sessionId ?? null,
      direction: args.direction,
    },
    select: { id: true },
  });
  return row.id;
}

// Adds one round's titles and counts. Increments rather than overwrites, so a
// run cut short by Stop or the run cap still leaves what it got through.
export async function recordJobSearchRound(
  jobSearchId: string,
  round: Partial<JobSearchYield> & { titles?: string[] },
): Promise<void> {
  await prisma.jobSearch.update({
    where: { id: jobSearchId },
    data: {
      ...(round.titles?.length ? { titles: { push: round.titles } } : {}),
      resultCount: { increment: round.resultCount ?? 0 },
      postingCount: { increment: round.postingCount ?? 0 },
      liveCount: { increment: round.liveCount ?? 0 },
      matchedCount: { increment: round.matchedCount ?? 0 },
    },
    select: { id: true },
  });
}

// This user's recent searches, newest first, so a repeat ask can look past
// what the last one searched. Recent only: boards post new roles every week,
// so last month's search is no reason to avoid the obvious title today.
const RECENT_SEARCHES = 5;
const RECENT_SEARCH_MS = 7 * 24 * 60 * 60 * 1000;

export async function listRecentSearches(
  userId: string,
): Promise<Array<{ id: string; direction: string; titles: string[] }>> {
  return await prisma.jobSearch.findMany({
    where: {
      userId,
      createdAt: { gte: new Date(Date.now() - RECENT_SEARCH_MS) },
      titles: { isEmpty: false },
    },
    orderBy: { createdAt: "desc" },
    take: RECENT_SEARCHES,
    select: { id: true, direction: true, titles: true },
  });
}
