// Last-resort board discovery: given a company's careers page (or homepage),
// find a way to read the jobs behind it. Three strategies, cheapest first — the
// board the page itself points at, a branded iCIMS site, then the generic
// probe.
//
// This is the ONE place the generic probe is reached from the hunt path, and
// deliberately so: it runs once, on a detect miss, whereas `probeAtsBoards`
// fans `testScrape` across ~24 slug candidates and paying ~25s of speculative
// discovery per candidate would multiply catastrophically.
//
// Most boards can't be reached by guessing. A Workday board lives at
// {tenant}.{shard}.myworkdayjobs.com/{site}, where the shard (wd1..wd108+) is
// an unguessable data-center marker; a Greenhouse or Ashby slug is whatever the
// company typed at signup. What every one of them has is a careers page that
// LINKS to it, so the first strategy reads the page for the address of any
// tenant board (`findEmbeddedBoards`) — one mechanism for every wired provider,
// not a resolver per ATS.
//
// iCIMS' modern career sites (Jibe) are the exception that needs its own step:
// they render an Angular app on a custom domain and expose JSON at
// {careers-origin}/api/jobs, so there is no recognizable host to find in the
// page — only origins to try.
//
// Deliberately NOT wired into `testScrape` itself: `probeAtsBoards` fans that
// out over the slug candidates in parallel, and a page fetch per miss would
// multiply badly. This runs once, on the tool's detect-miss path.

import { findEmbeddedBoards } from "./ats";
import { fetchText, MIN_REAL_JOBS } from "./ats/shared";
import {
  probeGenericBoard,
  QUICK_PROBE_BUDGET_MS,
} from "./generic/genericProbe";
import { htmlHeaders } from "./recipe/runRecipe";

import { testScrape } from "./index";

import type { AtsProvider, ScrapeSource } from "./types";

// Cap the iCIMS origin fan-out — the page can carry a lot of hrefs.
const MAX_ICIMS_ORIGINS = 6;
// A careers page points at its own board, and sometimes a second one for a
// subsidiary or a region. A page pointing at more than this is a directory —
// a portfolio, an aggregator, a "companies hiring" post — and picking one off
// it would be picking another employer's board.
const MAX_BOARDS_ON_OWN_PAGE = 3;

export type ResolvedBoard = {
  boardUrl: string;
  // "recipe" when the generic probe worked the board out rather than a named
  // ATS resolving it — the URL is just as usable, it's read differently.
  provider: ScrapeSource;
  jobCount: number;
  companyName: string;
  sampleTitles: string[];
  truncatedAt?: number;
};

// A board the page points at that reads fine and lists almost nothing. A
// different finding from "no board": the company has one, and it's empty.
export type QuietBoard = {
  boardUrl: string;
  provider: AtsProvider;
  jobCount: number;
};

export type ResolveBoardResult =
  | { ok: true; board: ResolvedBoard }
  | {
      ok: false;
      reason: string;
      quietBoards: QuietBoard[];
      // The page, or a board behind it, couldn't be reached this minute — the
      // miss says nothing about whether a board exists.
      transient: boolean;
    };

export async function resolveBoardFromCareersPage(
  url: string,
  // `inferFromPage: false` stops at the boards the page NAMES. For a caller
  // that runs the full-budget probe on the page itself right after, so the
  // quick one here would only be the same requests sent twice.
  opts: { inferFromPage?: boolean } = {},
): Promise<ResolveBoardResult> {
  // iCIMS fast path: the URL the hunter landed on is usually the careers site
  // itself, so try its own origin before paying for a page fetch.
  const origin = originOf(url);
  if (origin) {
    const direct = await verify(`${origin}/api/jobs`);
    if (direct.found === "board") return { ok: true, board: direct.board };
  }

  const page = await fetchText(url, { headers: htmlHeaders() });
  const html = page.ok ? page.text : (page.body ?? "");
  if (!page.ok && html === "") {
    return {
      ok: false,
      reason: `couldn't fetch ${url} to look for the board behind it (${page.error})`,
      quietBoards: [],
      transient: page.transient,
    };
  }

  const embedded = findEmbeddedBoards(html);
  if (embedded.length > MAX_BOARDS_ON_OWN_PAGE) {
    return {
      ok: false,
      reason: `${url} links to ${embedded.length} different job boards (${embedded
        .slice(0, 5)
        .map((b) => b.boardUrl)
        .join(
          ", ",
        )}…), so it's a directory of employers rather than one company's careers page — test the one that is this company's directly`,
      quietBoards: [],
      transient: false,
    };
  }
  // Only a board the page itself names can be called quiet or unreachable. The
  // iCIMS origins below are guesses, and a guess that answers with an empty
  // list, or times out, is evidence of nothing.
  const quietBoards: QuietBoard[] = [];
  let transient = false;
  for (const { boardUrl } of embedded) {
    const verified = await verify(boardUrl);
    if (verified.found === "board") return { ok: true, board: verified.board };
    if (verified.found === "quiet") quietBoards.push(verified.board);
    else transient ||= verified.transient;
  }

  // iCIMS: probe the Jibe API on any careers-ish origin the page points at.
  for (const candidate of icimsOriginCandidates(url, html)) {
    const verified = await verify(`${candidate}/api/jobs`);
    if (verified.found === "board") return { ok: true, board: verified.board };
  }

  // Nothing named matched — try to work the board out from first principles.
  // The probe verifies its own result by running the recipe it inferred, so a
  // hit here is as real as a named-ATS one.
  // Short budget on purpose: this sits on `test_scrape`'s miss path, which the
  // URL hunter calls several times per company, so whatever it costs is paid
  // per TURN. The full-budget probe runs once per company on the scrape path.
  const probed =
    opts.inferFromPage === false
      ? null
      : await probeGenericBoard(url, { budgetMs: QUICK_PROBE_BUDGET_MS });
  if (probed?.ok && probed.data.jobs.length >= MIN_REAL_JOBS) {
    return {
      ok: true,
      board: {
        boardUrl: url,
        provider: "recipe",
        jobCount: probed.data.jobs.length,
        companyName: probed.data.companyName,
        sampleTitles: probed.data.jobs.slice(0, 5).map((j) => j.title),
      },
    };
  }

  const linked =
    embedded.length > 0
      ? `the board${embedded.length === 1 ? "" : "s"} it links to (${embedded.map((b) => b.boardUrl).join(", ")}) didn't produce ${MIN_REAL_JOBS}+ postings`
      : "it links to no recognized board";
  const inferred = probed
    ? `, and the generic probe struck out (tried ${probed.ok ? "everything" : probed.tried.join(", ")})`
    : "";
  return {
    ok: false,
    reason: `nothing readable found via ${url}: ${linked}, no iCIMS jobs API answered${inferred}. The board may be injected by client-side JS that isn't in the static HTML — try a deeper /careers or /jobs page, or web_search "<Company> careers"`,
    quietBoards,
    transient,
  };
}

type Verified =
  | { found: "board"; board: ResolvedBoard }
  | { found: "quiet"; board: QuietBoard }
  | { found: "nothing"; transient: boolean };

async function verify(boardUrl: string): Promise<Verified> {
  const r = await testScrape(boardUrl);
  if (!r.ok) return { found: "nothing", transient: r.transient === true };
  if (r.jobCount < MIN_REAL_JOBS) {
    return {
      found: "quiet",
      board: {
        boardUrl: r.boardUrl,
        provider: r.provider,
        jobCount: r.jobCount,
      },
    };
  }
  return {
    found: "board",
    board: {
      boardUrl: r.boardUrl,
      provider: r.provider,
      jobCount: r.jobCount,
      companyName: r.companyName,
      sampleTitles: r.sampleTitles,
      ...(r.truncatedAt != null ? { truncatedAt: r.truncatedAt } : {}),
    },
  };
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

// Careers origins worth probing for an iCIMS `/api/jobs`. The page's own origin
// first, then the conventional careers subdomains synthesized from the
// registrable domain (www.amd.com → careers.amd.com), then any careers-ish or
// icims.com link in the HTML — so a bare homepage still resolves.
function icimsOriginCandidates(inputUrl: string, html: string): string[] {
  const origins: string[] = [];
  const push = (o: string | null) => {
    if (o && !origins.includes(o)) origins.push(o);
  };

  try {
    const u = new URL(inputUrl);
    push(u.origin);
    const parts = u.hostname.toLowerCase().split(".");
    const registrable =
      parts.length > 2 ? parts.slice(-2).join(".") : u.hostname.toLowerCase();
    for (const sub of ["careers", "jobs"]) {
      if (!u.hostname.toLowerCase().startsWith(`${sub}.`)) {
        push(`https://${sub}.${registrable}`);
      }
    }
  } catch {
    /* non-URL input — rely on the hrefs below */
  }

  for (const m of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    let abs: URL;
    try {
      abs = new URL(m[1], inputUrl);
    } catch {
      continue;
    }
    const host = abs.hostname.toLowerCase();
    if (
      /^(careers|jobs|talent|join|work)\b/.test(host) ||
      host.includes("icims.com")
    ) {
      push(abs.origin);
    }
  }

  // The page's own origin was already probed by the caller's fast path.
  return origins.slice(0, MAX_ICIMS_ORIGINS);
}
