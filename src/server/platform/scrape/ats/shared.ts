import { assertPublicUrl } from "@/server/platform/net/assertPublicUrl";
import type { ApplicationQuestionsEnvelope } from "@/shared/applicationQuestions";
import { randRange } from "@/shared/utils/random";

import { currentScrapeSignal, scrapeFetchSignal } from "../scrapeSignal";

import type {
  AtsProvider,
  ScrapeResult,
  ScrapedCompany,
  ScrapedJob,
} from "../types";

// Deterministic per-ATS scraping, decomposed one file per provider under
// providers/. Zero LLM cost — we hit the well-known endpoints (JSON, GraphQL,
// or HTML) and shape responses into ScrapedCompany. This module holds the
// contract every provider implements plus the helpers they share; index.ts
// assembles the ordered registry and derives the public API from it.
//
// A provider's detect() returns an AtsHandler. Simple providers (a single JSON
// GET that contains everything) ship `jsonUrl` + `parse`; providers that need
// paging / GraphQL / multi-step fetches ship a `fetchAll` function that builds
// the ScrapedCompany itself. See providers/workday.ts and providers/gem.ts for
// the latter pattern.
export type AtsHandler = {
  provider: AtsProvider;
  // The board as a person would open it, in the one form `detect` recognizes
  // for it. Whatever shape of link led here — a posting URL, an API URL, an
  // embed script — this is what gets stored as the company's board.
  boardUrl: string;
} & (
  | {
      jsonUrl: string;
      parse: (data: unknown, slug: string) => ScrapedCompany;
    }
  | {
      fetchedUrl: string;
      fetchAll: (opts?: FetchAllOpts) => Promise<ScrapeResult>;
    }
);

export type FetchAllOpts = {
  // Read just enough to say the board works — its first page and a handful of
  // postings — instead of everything on it. A verification asks "does this URL
  // produce real jobs", and answering that with a full read costs a request per
  // posting: several candidates checked at once put hundreds of requests on one
  // ATS inside a few seconds, which is what gets a whole deployment rate
  // limited.
  sample?: boolean;
};

const SAMPLE_JOB_CAP = 6;

// The most postings a read may fetch: the provider's own ceiling, or the sample
// size when the caller only wants proof the board reads.
export function jobCap(
  fullCap: number,
  opts: FetchAllOpts | undefined,
): number {
  return opts?.sample ? Math.min(fullCap, SAMPLE_JOB_CAP) : fullCap;
}

// Company-level context threaded into the questions fetchers. `greenhouseSlug`
// lets us recover the board slug for custom-domain Greenhouse integrations whose
// per-job URL has had its host stripped.
export type QuestionsHints = { greenhouseSlug?: string | null };

// The contract every ATS provider module implements. index.ts assembles the
// ordered registry from these and derives detectAts + fetchApplicationQuestions
// from it.
export type AtsProviderModule = {
  provider: AtsProvider;
  // Strict board detection for scraping. Returns an AtsHandler or null.
  detect: (url: string) => AtsHandler | null;
  // Whether one URL here is one employer's board, so a link to it on a
  // company's own careers page names that company's board. False for a provider
  // that IS a single employer's site (a link to amazon.jobs says nothing about
  // whose roles those are) and for iCIMS, whose `detect` matches a path on any
  // host rather than a host.
  tenantBoards: boolean;
  // Questions routing. matchesQuestions may be broader than detect (e.g.
  // Greenhouse custom-domain URLs recovered via the slug hint). Absent → the
  // router returns {status:"unsupported"} for this provider's URLs by design.
  matchesQuestions?: (url: string, hints: QuestionsHints) => boolean;
  fetchQuestions?: (
    url: string,
    hints: QuestionsHints,
  ) => Promise<ApplicationQuestionsEnvelope>;
  // The board's own id for the posting a URL points at, in one form: the same
  // for a link found anywhere (tracking params, any letter case) and for the
  // `sourceUrl` this provider's reader gives that posting. Null when the URL
  // names a board but no posting. Absent → postings on this provider can't be
  // addressed one at a time.
  postingId?: (url: string) => string | null;
  // Read one posting without reading its board. Only where a board read is
  // slow — paged, a request per posting — and the posting's own endpoint says
  // whether it is still up.
  fetchPosting?: (url: string) => Promise<PostingRead>;
};

// What reading one posting found.
export type PostingRead =
  | { status: "live"; job: ScrapedJob; companyName: string }
  // The board answered, and the posting isn't on it.
  | { status: "gone" }
  // Nothing answered for it: a rate limit, a failed board read, or a read that
  // stopped short of the whole board. Says nothing about the posting.
  | { status: "unreachable"; error: string };

// The statuses a posting's own endpoint answers once it has been taken down.
// Workday answers 403 rather than 404 for a posting it has taken down.
export const POSTING_GONE_STATUSES = new Set([403, 404, 410]);

// One posting's endpoint failed: gone if it said so, otherwise unknown.
export function postingFetchFailed(failure: FetchFailure): PostingRead {
  return failure.status !== undefined &&
    POSTING_GONE_STATUSES.has(failure.status)
    ? { status: "gone" }
    : { status: "unreachable", error: failure.error };
}

// How many real postings a URL must yield before it counts as a working board.
// One entry is almost always an "Open Application" / "Don't see your role?"
// template rather than a board. Every discovery path shares this number — the
// slug probe, the careers-page resolver, the hunter's own success criterion,
// and the generic probe — so they can't drift into disagreeing about what
// "works" means.
export const MIN_REAL_JOBS = 2;

// -- shared parsing helpers ----------------------------------------------

// Keys whose values are huge text blobs (already captured in rawContent) or
// pure noise — excluded from the raw attributes bag so it stays an at-a-glance
// metadata snapshot, not a second copy of the posting body.
const RAW_ATTR_SKIP = new Set<string>([
  // description / body blobs — live in rawContent already
  "descriptionHtml",
  "descriptionPlain",
  "description",
  "content",
  "descriptionBody",
  "descriptionBodyPlain",
  "additional",
  "additionalPlain",
  "opening",
  "openingPlain",
  "jobDescription",
  "compensationHtml",
  "jobPostSectionHtml",
  "lists",
  "descriptionParts",
  "salaryDescription",
  // noise / opaque internals
  "data_compliance",
  "similarJobs",
  "userAuthenticated",
  "questionnaireId",
  "jobPostingSiteId",
  "@context",
  "@type",
]);

// Dump a provider's raw job object into ScrapedJob.attributes: every top-level
// field that isn't a description blob or noise, values left in their native
// shape (nested objects/arrays preserved for audit — attributePairs() flattens
// them for the LLM). Intentionally NOT curated: capturing the raw response
// wholesale means a newly-added or drifted ATS can't silently drop a field just
// because nobody wired a column for it. The cleaned columns (location/comp/…)
// are the promoted view on top; overlap with them is deliberate. Returns
// undefined when nothing survives so the column stays NULL.
export function rawAttrs(
  obj: Record<string, unknown>,
  extraClose?: string[],
): Record<string, unknown> | undefined {
  const skip = extraClose
    ? new Set([...RAW_ATTR_SKIP, ...extraClose])
    : RAW_ATTR_SKIP;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (skip.has(k) || v == null || v === "") continue;
    if (Array.isArray(v) && v.length === 0) continue;
    if (
      typeof v === "object" &&
      !Array.isArray(v) &&
      Object.keys(v).length === 0
    )
      continue;
    out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

// -- the one outbound request -------------------------------------------------

export type FetchFailure = {
  ok: false;
  error: string;
  // Set when the server answered. Absent when the request never completed.
  status?: number;
  // What it answered with. An error page is still a page: a branded careers
  // wrapper can serve a 403 shell that carries its board's address.
  body?: string;
  // A rate limit, a server error, a timeout or a dropped connection: the
  // failure describes this minute, not the board, and the same request may
  // succeed on the next try. A caller must never record it as "unreadable".
  transient: boolean;
};

type FetchTextInit = Omit<RequestInit, "headers" | "signal"> & {
  headers?: Record<string, string>;
};

const TRANSIENT_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
// The two statuses that mean "slow down and ask again".
const RETRY_STATUSES = new Set([429, 503]);
const MAX_RETRIES = 2;
const RETRY_BASE_MS = 800;
const MAX_RETRY_WAIT_MS = 5_000;
// Requests in flight per site, across every scrape in this process. Each
// provider already caps its own fan-out; this is what holds when several reads
// of the same ATS run side by side.
const MAX_CONCURRENT_PER_SITE = 6;
// A lookup that says the name does not exist is an answer about the board.
const PERMANENT_NETWORK_CODES = new Set(["ENOTFOUND"]);

// Fetch a URL as text, with the timeout, the ambient abort, the SSRF guard, the
// per-site concurrency gate and the rate-limit retry every request in this
// layer needs. Returns the body plus the URL actually fetched (after
// redirects), or a failure that says whether it was transient.
//
// `signal` is not a caller option: it already carries the per-request timeout
// AND the ambient scrape abort, so a caller substituting its own would drop one
// or both.
export async function fetchText(
  url: string,
  init: FetchTextInit = {},
  timeoutMs = 20_000,
): Promise<{ ok: true; text: string; finalUrl: string } | FetchFailure> {
  try {
    // SSRF guard: ATS fetchers reach hosts derived from agent/careers-page input
    // (iCIMS matches any host), so refuse internal targets before the request.
    await assertPublicUrl(url);
  } catch (err) {
    return { ok: false, error: `${url}: ${errorText(err)}`, transient: false };
  }

  const { headers, ...rest } = init;
  const gate = siteGate(url);
  let failure: FetchFailure = {
    ok: false,
    error: `${url}: not attempted`,
    transient: true,
  };
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    await gate.enter();
    try {
      const res = await fetch(url, {
        redirect: "follow",
        ...rest,
        headers: { "User-Agent": "HankBot/0.1", ...headers },
        signal: scrapeFetchSignal(timeoutMs),
      });
      if (res.ok) {
        return { ok: true, text: await res.text(), finalUrl: res.url || url };
      }
      failure = {
        ok: false,
        error: `${url}: ${res.status} ${res.statusText}`,
        status: res.status,
        body: await res.text().catch(() => ""),
        transient: TRANSIENT_STATUSES.has(res.status),
      };
      if (!RETRY_STATUSES.has(res.status) || attempt === MAX_RETRIES) {
        return failure;
      }
      gate.pauseFor(retryWaitMs(res.headers.get("retry-after"), attempt));
    } catch (err) {
      // A timeout already spent this request's whole budget, and a Stop means
      // nobody is waiting for the answer — neither is worth a second attempt.
      return {
        ok: false,
        error: `${url}: ${errorText(err)}`,
        transient: !PERMANENT_NETWORK_CODES.has(networkErrorCode(err)),
      };
    } finally {
      gate.leave();
    }
    if (currentScrapeSignal()?.aborted) return failure;
  }
  return failure;
}

// A provider's list request failed, so the whole read did. Building the result
// here is what keeps "rate limited" from reaching a caller as "this board
// can't be read".
export function boardFetchFailed(
  label: string,
  failure: FetchFailure,
  hint = "",
): ScrapeResult {
  return {
    ok: false,
    error: `${label} ${failure.error}${hint}`,
    ...(failure.transient ? { kind: "transient" as const } : {}),
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// undici reports a failed connection as `TypeError: fetch failed` with the
// system error on `cause`.
function networkErrorCode(err: unknown): string {
  const cause = err instanceof Error ? (err.cause as unknown) : null;
  if (cause && typeof cause === "object" && "code" in cause) {
    return String(cause.code);
  }
  return "";
}

// `Retry-After` in seconds when the server sent one, else exponential — capped
// either way, because this wait is spent inside someone's scrape budget.
function retryWaitMs(retryAfter: string | null, attempt: number): number {
  const seconds = Number(retryAfter);
  const asked =
    retryAfter && Number.isFinite(seconds) && seconds > 0
      ? seconds * 1000
      : RETRY_BASE_MS * 2 ** attempt;
  return Math.min(asked, MAX_RETRY_WAIT_MS) + randRange(0, 250);
}

// -- per-site gate ------------------------------------------------------------
//
// Keyed on the last two host labels, not the hostname: a multi-tenant ATS gives
// every customer a subdomain (`acme.wd5.myworkdayjobs.com`) and rate limits the
// lot together, so five tenants read at once are one site as far as it's
// concerned.

class SiteGate {
  private active = 0;
  private resumeAt = 0;
  private readonly waiting: Array<() => void> = [];

  async enter(): Promise<void> {
    if (this.active >= MAX_CONCURRENT_PER_SITE) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active += 1;
    }
    const wait = this.resumeAt - Date.now();
    if (wait > 0) await sleep(wait);
  }

  // Hands the slot straight to the next waiter, so `active` never dips and a
  // newcomer can't jump the queue.
  leave(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.active -= 1;
  }

  // The site asked for a pause, and it applies to everyone queued for it — not
  // only to the request that happened to be told.
  pauseFor(ms: number): void {
    this.resumeAt = Math.max(this.resumeAt, Date.now() + ms);
  }
}

const siteGates = new Map<string, SiteGate>();

function siteGate(url: string): SiteGate {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    /* an unparseable URL fails in fetch; it still needs a gate to pass through */
  }
  const site = host.split(".").slice(-2).join(".");
  let gate = siteGates.get(site);
  if (!gate) {
    gate = new SiteGate();
    siteGates.set(site, gate);
  }
  return gate;
}

// Ends early on Stop, so a paused site can't hold a stopped run.
function sleep(ms: number): Promise<void> {
  const signal = currentScrapeSignal();
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}
