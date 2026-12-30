// Search for open roles without picking companies first, and put what fits on
// the role search's shortlist board. Runs in the background: find_jobs starts it
// and the user keeps the chat (backgroundKind.ts is how its words come back).
//
//   terms → search the job boards → confirm each posting is still listed →
//   save the new ones on the search's board → pass on the obvious no's from
//   what the board says about them (the pre-scan) → read the rest in full (the
//   scan) → repeat with further titles until enough survive → look up the
//   companies behind the survivors → rank → the board
//
// It reuses the company path's stages rather than copying them: the same
// metadata pass (runPreScan), the same full read (runScan) and the same ranker
// and board (runShortlist), each given the search's BoardScope instead of a
// company's. A matched title doesn't make a hit a fit — "Head of Engineering"
// finds civil-engineering firms too — so the metadata pass earns its place
// here as on a company board: it keeps whatever it isn't sure of, and what it
// passes on sits on the board with its reason, one click from a full read.
//
// No company joins the watchlist here. The search's roles sit on its own board,
// and settling it (commit_job_search) is what adds the companies behind the
// roles the user picks. The ones they hold stay on the search's board, and the
// next search ranks them again beside what it finds.
//
// How far it got is on its JobSearch row, a round at a time, and everything it
// found is in the database. So entering it again with the same id carries on
// from the last round it finished (a server that went away mid-search), and a
// search that ran out of time leaves its unread roles for the next one, which
// reads them before it searches again.

import { statusEvent } from "@/server/contracts";
import type { StepArgs } from "@/server/contracts";
import { prisma } from "@/server/db/prisma";
import {
  loadJobSearchPosition,
  recordJobSearchRound,
} from "@/server/entities/jobs/jobSearch";
import {
  boardScopeWhere,
  onBoardWhere,
} from "@/server/entities/jobs/shortlistPool";
import { JobInteractionStatus } from "@/server/generated/prisma/client";
import { procedure } from "@/server/procedures/lib/procedure";
import { runPreScan } from "@/server/procedures/registry/preScan";
import { runScan } from "@/server/procedures/registry/scan";
import { runShortlist } from "@/server/procedures/registry/shortlist";
import { runSubAgent } from "@/server/subagents/lib/runSubAgent";
import { jobSearchTermsSubAgent } from "@/server/subagents/registry/jobSearchTerms";
import { SEARCH_SCOPE } from "@/shared/shortlistBoardScope";
import { nowMs } from "@/shared/utils/now";
import { joinList } from "@/shared/utils/text";

import { loadJobSearchTermsInput } from "./loadJobSearchTermsInput";
import {
  loadPoolCompaniesToLookUp,
  lookUpPoolCompanies,
} from "./lookUpPoolCompanies";
import { recheckHeldRoles } from "./recheckHeldRoles";
import { buildSearchQueries, runSearchRound } from "./searchRound";

// Stop once this many roles survive the full read: enough for a ranker to pick
// from without paying to read a hundred.
const TARGET_MATCHES = 20;
// The most full reads one search pays for, about $0.20 at today's prices.
const MAX_FULL_READS = 150;
// Titles searched per round: six boards each, so about twenty queries.
const TITLES_PER_ROUND = 3;
const MAX_ROUNDS = 4;
// A round needs this much of the run left to be worth starting: searching and
// confirming take half a minute, and the full read wants the rest.
const ROUND_BUDGET_MS = 120_000;

export const runJobSearch = procedure(
  "job_search",
  async (
    args: StepArgs & { jobSearchId: string; direction: string },
  ): Promise<{ hasBoard: boolean }> => {
    const { jobSearchId } = args;
    await args.say(statusEvent("Working out what to search for…"));
    const position = await loadJobSearchPosition(jobSearchId);
    const searchedTitles = [...position.titles];
    let pendingTitles: string[] = [];
    let locations: string[] = [];
    const seenPostings = new Set<string>();
    let reads = position.readCount;
    let matched = position.matchedCount;
    let found = position.liveCount;
    let searchFailed = false;

    /* eslint-disable no-await-in-loop -- each round searches past the titles the
       last one ran and reads within what the last one left of the budget */
    for (let round = position.roundCount; round < MAX_ROUNDS; round++) {
      args.signal?.throwIfAborted();
      if (matched >= TARGET_MATCHES || reads >= MAX_FULL_READS) break;
      if (args.deadlineAt && args.deadlineAt - nowMs() < ROUND_BUDGET_MS) {
        break;
      }

      if (pendingTitles.length === 0) {
        const terms = await runSubAgent(
          jobSearchTermsSubAgent,
          await loadJobSearchTermsInput({
            userId: args.userId,
            jobSearchId,
            direction: args.direction,
            searchedTitles,
          }),
          args,
        );
        // No titles left to try — or none to start with, which the user
        // hears about below.
        if (!terms.ok) break;
        pendingTitles = terms.output.titles;
        if (terms.output.locations.length) locations = terms.output.locations;
      }
      const titles = pendingTitles.slice(0, TITLES_PER_ROUND);
      pendingTitles = pendingTitles.slice(TITLES_PER_ROUND);
      searchedTitles.push(...titles);

      await args.say(
        statusEvent(
          `Looking for ${quoteList(titles)}${locations.length ? ` in ${joinList(locations, "or")}` : ""}…`,
        ),
      );
      const result = await runSearchRound({
        ...args,
        jobSearchId,
        queries: buildSearchQueries(titles, locations),
        seenPostings,
        saveLimit: MAX_FULL_READS - reads,
      });
      found += result.liveCount;
      if (result.searchFailed) {
        searchFailed = true;
        await recordJobSearchRound(jobSearchId, { titles });
        break;
      }
      // Judges what's new on the search's board from its metadata, so the
      // obvious no's never cost a full read. A pass that fails judges nothing
      // and everything goes to the full read.
      const preScan =
        result.saved > 0
          ? await runPreScan({ ...args, scope: SEARCH_SCOPE })
          : null;
      // Its own counts, not this round's: it judges whatever on the board
      // hasn't been, which can include an earlier search's unread saves.
      const judged = preScan?.ok && preScan.mode === "ran" ? preScan : null;
      await args.say(
        statusEvent(
          describeRound(result, {
            passedOn: judged?.skippedJobs ?? 0,
            reading: judged?.survivingJobs ?? result.saved,
          }),
        ),
      );

      // Reads whatever is waiting on the search's board — this round's saves,
      // plus any an earlier search saved and never got to.
      const scan = await runScan({
        ...args,
        scope: SEARCH_SCOPE,
        limit: MAX_FULL_READS - reads,
      });
      // Stopped partway through the reads: the round isn't finished, so it isn't
      // recorded as one.
      args.signal?.throwIfAborted();
      const readCount = scan.matched + scan.skipped + scan.errors;
      reads += readCount;
      matched += scan.matched;
      await recordJobSearchRound(jobSearchId, {
        titles,
        resultCount: result.resultCount,
        postingCount: result.postingCount,
        liveCount: result.liveCount,
        matchedCount: scan.matched,
        readCount,
      });
      if (scan.rateLimited || scan.timedOut) break;
      if (matched > 0 && matched < TARGET_MATCHES && round + 1 < MAX_ROUNDS) {
        await args.say(
          statusEvent(
            `${matched} worth a closer look so far — searching a little wider…`,
          ),
        );
      }
    }
    /* eslint-enable no-await-in-loop */
    args.signal?.throwIfAborted();

    // Something to rank, or a board already open (an earlier search's, or the
    // passes this one's read made): the ranker and the board take it from here.
    const [scanned, onBoard, foundByThisSearch] = await Promise.all([
      prisma.jobInteraction.count({
        where: {
          userId: args.userId,
          ...boardScopeWhere(SEARCH_SCOPE),
          status: JobInteractionStatus.SCANNED,
        },
      }),
      prisma.jobInteraction.count({
        where: {
          userId: args.userId,
          ...boardScopeWhere(SEARCH_SCOPE),
          ...onBoardWhere(),
        },
      }),
      prisma.jobInteraction.count({
        where: { userId: args.userId, jobSearchId },
      }),
    ]);
    // An open board this search had no part in. Said apart from the board's own
    // introduction, which would credit this search with what's on it.
    if (scanned === 0 && onBoard > 0 && foundByThisSearch === 0) {
      await args.say({
        type: "text",
        text: describeNothingFound({ searchedTitles, found, searchFailed }),
      });
      await args.say({
        type: "text",
        text: "The board from your last search is still open, just as it was.",
      });
      return { hasBoard: true };
    }
    if (scanned > 0 || onBoard > 0) {
      // A new ranking takes in what earlier searches held, so drop the ones
      // that came down first.
      const cameDown = scanned > 0 ? await recheckHeldRoles(args) : 0;
      if (cameDown > 0) {
        // Text rather than a status line: roles the user was holding are gone
        // from the board, and the note is where they find out why.
        await args.say({
          type: "text",
          text: `${cameDown} role${cameDown === 1 ? "" : "s"} waiting in your role search ${cameDown === 1 ? "has" : "have"} come down since you last looked.`,
        });
      }
      // After the recheck, so a company whose only role just came down isn't
      // looked up for nothing.
      const companies =
        scanned > 0 ? await loadPoolCompaniesToLookUp(args.userId) : [];
      if (companies.length > 0) {
        await args.say(
          statusEvent(
            companies.length === 1
              ? `Looking up ${companies[0].name}…`
              : `Looking up the ${companies.length} companies behind the roles that fit…`,
          ),
        );
        await lookUpPoolCompanies(args, companies);
      }
      await runShortlist({
        ...args,
        scope: SEARCH_SCOPE,
        direction: args.direction,
      });
      return { hasBoard: true };
    }

    await args.say({
      type: "text",
      text: describeNothingFound({ searchedTitles, found, searchFailed }),
    });
    return { hasBoard: false };
  },
);

function describeRound(
  r: {
    postingCount: number;
    liveCount: number;
    alreadySeen: number;
    ruledOut: number;
    saved: number;
  },
  // Of the saved roles, how many the metadata pass passed on, and how many go
  // on to the full read.
  next: { passedOn: number; reading: number },
): string {
  if (r.postingCount === 0) return "No postings came back for those.";
  const open = `${r.liveCount} of the ${r.postingCount} postings I found ${r.liveCount === 1 ? "is" : "are"} still open`;
  const skipped = [
    r.alreadySeen > 0 ? `${r.alreadySeen} you've seen` : null,
    r.ruledOut > 0 ? `${r.ruledOut} at companies you've set aside` : null,
  ].filter(Boolean);
  return `${open}${skipped.length ? ` (${skipped.join(", ")})` : ""}. ${describeNext(r.saved, next)}`;
}

function describeNext(
  saved: number,
  { passedOn, reading }: { passedOn: number; reading: number },
): string {
  if (saved === 0) return "Nothing new among them.";
  if (passedOn === 0) return `Reading ${reading} in full…`;
  if (reading === 0) {
    return passedOn === 1
      ? "The new one clearly isn't what you're after."
      : `None of the ${passedOn} new ones is what you're after.`;
  }
  return `${passedOn} clearly ${passedOn === 1 ? "isn't" : "aren't"} what you're after; reading the other ${reading} in full…`;
}

function describeNothingFound(args: {
  searchedTitles: string[];
  found: number;
  searchFailed: boolean;
}): string {
  if (args.searchedTitles.length === 0) {
    return "I couldn't turn that into a search — tell me the role you're after in a few words (a title or two, and where), and I'll look again.";
  }
  if (args.searchFailed && args.found === 0) {
    return "The search itself didn't go through just now. Give it a minute and ask me again.";
  }
  const what = quoteList(args.searchedTitles);
  return args.found === 0
    ? `I searched company job boards for ${what} and nothing that's still open came back. A broader title, or another place, would give me more to work with.`
    : `I searched company job boards for ${what}. Everything still open was either something you've already seen or at a company you've set aside, so there's nothing new to show you. A broader title, or another place, would give me more to work with.`;
}

function quoteList(items: string[]): string {
  return joinList(items.map((t) => `“${t}”`));
}
