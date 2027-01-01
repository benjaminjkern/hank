// Search for open roles without picking companies first, and put what fits on
// the role search's shortlist board. Entered by `find_jobs` — Hank's tool;
// `direction` is what the user asked for.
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
// A search can take longer than one run has, so before each stage it checks
// there's time for it and otherwise leaves it to the next run, with where it had
// got to (JobSearchUnderWay). One cut off outright loses little: the roles it
// saved are on the search's board, and the next search reads them before it
// ranks.

import { statusEvent } from "@/server/contracts";
import type {
  JobSearchUnderWay,
  StepArgs,
  StepOutcome,
} from "@/server/contracts";
import { prisma } from "@/server/db/prisma";
import {
  createJobSearch,
  recordJobSearchRound,
} from "@/server/entities/jobs/jobSearch";
import {
  boardScopeWhere,
  onBoardWhere,
} from "@/server/entities/jobs/shortlistPool";
import { JobInteractionStatus } from "@/server/generated/prisma/client";
import { timeLeftMs } from "@/server/platform/agent/timeLeft";
import { procedure } from "@/server/procedures/lib/procedure";
import { runPreScan } from "@/server/procedures/registry/preScan";
import { runProfileEnrichmentGate } from "@/server/procedures/registry/profileEnrichmentGate";
import { runScan } from "@/server/procedures/registry/scan";
import { runShortlist } from "@/server/procedures/registry/shortlist";
import { runSubAgent } from "@/server/subagents/lib/runSubAgent";
import { jobSearchTermsSubAgent } from "@/server/subagents/registry/jobSearchTerms";
import { SEARCH_SCOPE } from "@/shared/shortlistBoardScope";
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
// What looking the companies up, ranking and the board need. The lookups are
// what varies: they're cut off if they run long (runEnrichCompanies).
const RANKING_BUDGET_MS = 150_000;

// Said when the profile can't yet judge a role against: Hank asks for what's
// missing, then searches.
const PROFILE_GAP_NUDGE =
  "(The user asked to search for roles, but their profile doesn't say enough yet to judge a role against — what they're after, where, and their floor. Ask for what's missing in one message and write it down. Then, if you're still setting up their profile, call commit_profile with what they asked for as the direction — the search starts when it passes; otherwise call find_jobs again.)";

export const runFindJobs = procedure(
  "find_jobs",
  async (
    input: StepArgs & { direction: string; underWay?: JobSearchUnderWay },
  ): Promise<StepOutcome> => {
    const { underWay, ...args } = input;
    if (!underWay) {
      // The search bar: roles get judged against what they're looking for.
      const verdict = await runProfileEnrichmentGate({
        ...args,
        bar: "search",
      });
      if (!verdict.ready) {
        return {
          next: {
            kind: "hank",
            nudge: PROFILE_GAP_NUDGE,
            profileGaps: {
              missing: verdict.missing,
              suggestedProbes: verdict.suggestedProbes,
            },
          },
        };
      }
    }

    const search = underWay ?? (await openSearch(args));
    const seenPostings = new Set(search.seenPostings);
    // Leaves the rest to the next run, from the stage `search` is at.
    const standDown = (): StepOutcome => ({
      next: {
        kind: "find_jobs",
        direction: args.direction,
        underWay: { ...search, seenPostings: [...seenPostings] },
      },
    });

    /* eslint-disable no-await-in-loop -- each round searches past the titles the
       last one ran and reads within what the last one left of the budget */
    while (search.stage !== "rank") {
      if (search.stage === "search") {
        if (
          search.matched >= TARGET_MATCHES ||
          search.reads >= MAX_FULL_READS ||
          search.rounds >= MAX_ROUNDS
        ) {
          search.stage = "rank";
          break;
        }
        if (timeLeftMs(args) < ROUND_BUDGET_MS) return standDown();
        search.stage = (await searchForMore(args, search, seenPostings))
          ? "read"
          : "rank";
        continue;
      }

      // Reads whatever is waiting on the search's board — this round's saves,
      // plus any an earlier search saved and never got to.
      const scan = await runScan({
        ...args,
        scope: SEARCH_SCOPE,
        limit: MAX_FULL_READS - search.reads,
      });
      const readNow = scan.matched + scan.skipped + scan.errors;
      search.reads += readNow;
      search.matched += scan.matched;
      await recordJobSearchRound(search.jobSearchId, {
        matchedCount: scan.matched,
      });
      if (scan.timedOut) {
        if (readNow > 0) {
          await args.say(
            statusEvent(
              `${readNow} of those ${scan.total} read so far, and ${search.matched} worth a closer look.`,
            ),
          );
        }
        return standDown();
      }
      search.stage = scan.rateLimited ? "rank" : "search";
      if (
        search.stage === "search" &&
        search.matched > 0 &&
        search.matched < TARGET_MATCHES &&
        search.rounds < MAX_ROUNDS
      ) {
        await args.say(
          statusEvent(
            `${search.matched} worth a closer look so far — searching a little wider…`,
          ),
        );
      }
    }
    /* eslint-enable no-await-in-loop */
    if (timeLeftMs(args) < RANKING_BUDGET_MS) return standDown();

    // Something to rank, or a board already open (an earlier search's, or the
    // passes this one's read made): the ranker and the board take it from here.
    const [scanned, onBoard] = await Promise.all([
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
    ]);
    if (scanned > 0 || onBoard > 0) {
      // A new ranking takes in what earlier searches held, so drop the ones
      // that came down first.
      const cameDown = scanned > 0 ? await recheckHeldRoles(args) : 0;
      if (cameDown > 0) {
        await args.say(
          statusEvent(
            `${cameDown} role${cameDown === 1 ? "" : "s"} waiting in your role search ${cameDown === 1 ? "has" : "have"} come down since you last looked.`,
          ),
        );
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
      return {};
    }

    await args.say({
      type: "text",
      text: describeNothingFound(search),
    });
    return {};
  },
);

// Puts the search on record and says it's starting.
async function openSearch(
  args: StepArgs & { direction: string },
): Promise<JobSearchUnderWay> {
  const jobSearchId = await createJobSearch({
    userId: args.userId,
    sessionId: args.sessionId,
    direction: args.direction,
  });
  await args.say(
    statusEvent(
      "Searching company job boards for you. This takes a couple of minutes: I check every posting is still open, then read the promising ones in full.",
    ),
  );
  return {
    jobSearchId,
    stage: "search",
    searchedTitles: [],
    pendingTitles: [],
    locations: [],
    seenPostings: [],
    rounds: 0,
    reads: 0,
    matched: 0,
    found: 0,
    searchFailed: false,
  };
}

// One round's search: the next titles, the postings they turn up, and the
// metadata pass over the new ones. Updates `search` as it goes. False when there
// was nothing left to search for, or the search itself failed.
async function searchForMore(
  args: StepArgs & { direction: string },
  search: JobSearchUnderWay,
  seenPostings: Set<string>,
): Promise<boolean> {
  const { jobSearchId } = search;
  if (search.pendingTitles.length === 0) {
    const terms = await runSubAgent(
      jobSearchTermsSubAgent,
      await loadJobSearchTermsInput({
        userId: args.userId,
        jobSearchId,
        direction: args.direction,
        searchedTitles: search.searchedTitles,
      }),
      args,
    );
    // No titles left to try — or none to start with, which the user hears
    // about at the end.
    if (!terms.ok) return false;
    search.pendingTitles = terms.output.titles;
    if (terms.output.locations.length) {
      search.locations = terms.output.locations;
    }
  }
  const titles = search.pendingTitles.slice(0, TITLES_PER_ROUND);
  search.pendingTitles = search.pendingTitles.slice(TITLES_PER_ROUND);
  search.searchedTitles.push(...titles);
  search.rounds++;

  await args.say(
    statusEvent(
      `Looking for ${quoteList(titles)}${search.locations.length ? ` in ${joinList(search.locations, "or")}` : ""}…`,
    ),
  );
  const result = await runSearchRound({
    ...args,
    jobSearchId,
    queries: buildSearchQueries(titles, search.locations),
    seenPostings,
    saveLimit: MAX_FULL_READS - search.reads,
  });
  search.found += result.liveCount;
  if (result.searchFailed) {
    search.searchFailed = true;
    await recordJobSearchRound(jobSearchId, { titles });
    return false;
  }
  await recordJobSearchRound(jobSearchId, {
    titles,
    resultCount: result.resultCount,
    postingCount: result.postingCount,
    liveCount: result.liveCount,
  });
  // Judges what's new on the search's board from its metadata, so the obvious
  // no's never cost a full read. A pass that fails judges nothing and
  // everything goes to the full read.
  const preScan =
    result.saved > 0
      ? await runPreScan({ ...args, scope: SEARCH_SCOPE })
      : null;
  // Its own counts, not this round's: it judges whatever on the board hasn't
  // been, which can include an earlier search's unread saves.
  const judged = preScan?.ok && preScan.mode === "ran" ? preScan : null;
  await args.say(
    statusEvent(
      describeRound(result, {
        passedOn: judged?.skippedJobs ?? 0,
        reading: judged?.survivingJobs ?? result.saved,
      }),
    ),
  );
  return true;
}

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
