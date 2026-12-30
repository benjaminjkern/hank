// A role search's own record: what was asked, which titles it searched, and
// how far down the funnel each stage got. Its roles point back at it
// (JobInteraction.jobSearchId) until a commit picks or closes them — a held
// role keeps pointing at it, waiting for the next search; the record outlives
// all of that, as the measure of what searching yields.

import { prisma } from "@/server/db/prisma";
import {
  listRunningBackgroundRuns,
  type RunningBackgroundRun,
} from "@/server/platform/runs/backgroundRun";

// What a role search's BackgroundRun row is filed under.
export const JOB_SEARCH_KIND = "job_search";

// The role search this user has going right now, if any. Until it's over its
// board is half-built: the passes its earlier stages write make the board look
// open long before anything on it has been ranked.
export async function getRunningJobSearch(
  userId: string,
): Promise<RunningBackgroundRun | null> {
  const running = await listRunningBackgroundRuns(userId);
  return running.find((run) => run.kind === JOB_SEARCH_KIND) ?? null;
}

export type JobSearchYield = {
  // URLs the web searches returned.
  resultCount: number;
  // Of those, distinct postings on a board a reader knows.
  postingCount: number;
  // Of those, still listed on their board.
  liveCount: number;
  // Of those, kept by the full read.
  matchedCount: number;
  // Roles read in full, whatever the read made of them.
  readCount: number;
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

// Take back a search that never started.
export async function deleteJobSearch(jobSearchId: string): Promise<void> {
  await prisma.jobSearch.delete({ where: { id: jobSearchId } });
}

// How far a search got, for the run that carries it on. All zero for a new one.
export async function loadJobSearchPosition(jobSearchId: string) {
  return await prisma.jobSearch.findUniqueOrThrow({
    where: { id: jobSearchId },
    select: {
      titles: true,
      liveCount: true,
      matchedCount: true,
      readCount: true,
      roundCount: true,
    },
  });
}

// Adds one finished round's titles and counts. Increments rather than
// overwrites, so a run cut short still leaves what it got through; a round it
// was in the middle of isn't counted, and is run again.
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
      readCount: { increment: round.readCount ?? 0 },
      roundCount: { increment: 1 },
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
