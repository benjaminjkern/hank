// Verify a careers URL produces real jobs, WITHOUT writing anything.
//
// SUB-AGENT ONLY — deliberately absent from `hankTools` (agent/hank/toolset.ts); Hank never sees it. It's the basic-info hunter's
// verifier: the canonical scan writes (Job upserts, JobInteraction creates,
// SURFACED events, the lastScrapedJobsAt stamp), and the hunter tests 3-5
// candidate URLs before finding the right one, so letting it run the real scan
// would pollute the user's DB with the wrong company's board. The orchestrator
// runs the real scan exactly once, after the hunter commits.
//
// On a DETECT miss (the URL isn't a recognized board at all) it falls back to
// resolveBoardFromCareersPage, which follows the page's own links to the board
// behind it. A recognized board that failed to read reports as one — so a
// failed slug guess never pays for a page fetch.
//
// The result has to keep three things apart, because the hunter's outcome
// hangs on which it was: a board that READS and lists almost nothing, a board
// that couldn't be REACHED this minute, and no board at all.
//
// Built per hunt (`testScrapeToolFor`) because a board that reads says nothing
// about WHOSE it is, and the one thing a deterministic check can add is that
// the board never mentions the company being hunted. That is said as advice:
// whose board it is stays the hunter's call.

import { z } from "zod";

import { toolError } from "@/server/platform/agent/toolError";
import { testScrape } from "@/server/platform/scrape";
import { MIN_REAL_JOBS } from "@/server/platform/scrape/ats/shared";
import { boardNamesCompany } from "@/server/platform/scrape/recipe/boardIdentity";
import { resolveBoardFromCareersPage } from "@/server/platform/scrape/resolveBoardFromCareersPage";
import { withScrapeSignal } from "@/server/platform/scrape/scrapeSignal";
import { normalizeUrlInput } from "@/shared/utils/url";

import type { ToolDef } from "../lib/types";

export function testScrapeToolFor(hunt: {
  // The company being hunted, as the caller named it.
  companyName: string;
}): ToolDef<{ url: string }> {
  return {
    name: "test_scrape",
    description: `Verify a careers URL produces real jobs, without writing anything to the database. Free + fast deterministic fetches, no LLM. It SAMPLES: a handful of postings proves a board reads, so a small count marked PARTIAL on a big board is expected.

Pass EITHER a board URL or a careers page. Recognized boards (greenhouse, lever, ashby, workday, teamtailor, gem, smartrecruiters, workable, icims, eightfold, rippling, oracle, jazzhr, amazon, apple, google, meta, shopify) are tested directly, from any link into the board — its root, one posting, or its embed script. If the URL ISN'T a recognized board — a company homepage, \`careers.{company}.com\`, a 'Life at {Company}' page — this reads the page and follows its own links to the board behind it, which is the ONLY way to reach a board nobody could guess (a Workday shard, an unpredictable slug) or a branded iCIMS career site. So when slug guesses miss, point this at the company's careers page.

Every result names the board URL to report as sourceUrl — use THAT, not the URL you passed in.

Three results are not a working board, and they mean different things:
- The board READS and lists fewer than ${MIN_REAL_JOBS} postings. Reached from the company's own careers page, that is their real board with nothing open. Reached from a guessed slug, it is more likely an abandoned or unrelated board — confirm the company's site links to it before believing it.
- RATE_LIMITED: the board couldn't be REACHED this minute. That says nothing about the board. Try it once more, and never conclude a board is unreadable from this.
- Anything else: there is no readable board at that URL.`,
    parser: z.object({
      url: z
        .string()
        .transform(normalizeUrlInput)
        .pipe(z.string().url())
        .describe(
          "A board URL to verify, OR a careers page / homepage to resolve a board from.",
        ),
    }),
    async handle({ url }, ctx) {
      const r = await withScrapeSignal(ctx.signal, () => testScrape(url));
      ctx.signal?.throwIfAborted();
      if (r.ok) {
        return {
          content: `test_scrape ${url}: ${describeBoard(r)}${whoseBoard(r, hunt.companyName)}${reportAs(r.boardUrl, url)}`,
        };
      }

      // A recognized board that failed to read is reported as that board. Only
      // a DETECT miss (no provider) means "this wasn't a board at all", which
      // is exactly the careers-page case worth resolving.
      if (r.provider) {
        return r.transient
          ? toolError(
              "RATE_LIMITED",
              `test_scrape ${url}: the ${r.provider} board couldn't be reached right now (${r.error}). That is this minute, not the board — try it once more before drawing any conclusion.`,
              "test_scrape:unreachable",
            )
          : toolError(
              "UPSTREAM_FETCH_FAILED",
              `test_scrape ${url}: failed (${r.provider}) — ${r.error}`,
              "test_scrape:scrape_failed",
            );
      }

      const resolved = await withScrapeSignal(ctx.signal, () =>
        resolveBoardFromCareersPage(url),
      );
      ctx.signal?.throwIfAborted();
      if (resolved.ok) {
        const b = resolved.board;
        return {
          content: `test_scrape ${url}: not a board itself, but the page leads to one. ${describeBoard(b)}${whoseBoard(b, hunt.companyName)}${reportAs(b.boardUrl, url)}`,
        };
      }
      if (resolved.quietBoards.length > 0) {
        const boards = resolved.quietBoards
          .map((b) =>
            describeBoard({ ...b, companyName: "", sampleTitles: [] }),
          )
          .join("\n");
        return {
          content: `test_scrape ${url}: not a board itself, and the page links to a board that reads fine with almost nothing on it.\n${boards}`,
        };
      }
      if (resolved.transient) {
        return toolError(
          "RATE_LIMITED",
          `test_scrape ${url}: couldn't be reached right now — ${resolved.reason}. That is this minute, not the board — try it once more before drawing any conclusion.`,
          "test_scrape:unreachable",
        );
      }
      return toolError(
        "UPSTREAM_FETCH_FAILED",
        `test_scrape ${url}: not a recognized board, and ${resolved.reason}.`,
        "test_scrape:no_board_found",
      );
    },
  };
}

function describeBoard(r: {
  provider: string;
  boardUrl: string;
  jobCount: number;
  companyName: string;
  sampleTitles: string[];
  truncatedAt?: number;
}): string {
  const count = `${r.jobCount} job${r.jobCount === 1 ? "" : "s"}`;
  if (r.jobCount < MIN_REAL_JOBS) {
    return `the ${r.provider} board at ${r.boardUrl} reads fine and lists ${count} — a real board with nothing (or one placeholder) on it, not a working one.`;
  }
  const titles = r.sampleTitles.length
    ? `\nsample titles: ${r.sampleTitles.map((t) => `"${t}"`).join(", ")}`
    : "";
  // A sampled board still verifies the URL — jobCount just isn't its size.
  const partial =
    r.truncatedAt != null
      ? ` (PARTIAL — the first ${r.truncatedAt} of a larger board; the URL is confirmed good, but this is not the board's real size)`
      : "";
  return `ok via ${r.provider}, ${count} found at ${r.boardUrl}${partial}, companyName="${r.companyName}"${titles}`;
}

// A board that reads can still be someone else's. When neither its address nor
// the name it gives itself mentions the hunted company, say so — and say what
// would settle it, because a missing name proves nothing by itself: plenty of
// companies post under an abbreviation or a parent's account.
function whoseBoard(
  board: { boardUrl: string; companyName: string; jobCount: number },
  huntedName: string,
): string {
  if (board.jobCount < MIN_REAL_JOBS) return "";
  const named = boardNamesCompany({
    companyName: huntedName,
    boardUrl: board.boardUrl,
    boardCompanyName: board.companyName,
  });
  if (named) return "";
  return `\n\nWhose board: nothing in this board's address or in the name it gives itself mentions "${huntedName}". It may still be theirs (an abbreviation, a legal name, a parent's account) or it may be a different company's. Check before reporting it: ${huntedName}'s own site linking to this board settles it. If their roles are posted only on a parent company's board, that is outcome="no_board" with parentCompany.`;
}

// The board in its canonical form is what gets stored, and it differs from what
// was passed whenever the hunter tested a posting, an embed, or a careers page.
function reportAs(boardUrl: string, testedUrl: string): string {
  return boardUrl === testedUrl
    ? ""
    : `\n\nReport ${boardUrl} as sourceUrl (not ${testedUrl}).`;
}
