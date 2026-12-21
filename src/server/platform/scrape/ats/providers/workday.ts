import type {
  ApplicationQuestion,
  ApplicationQuestionsEnvelope,
} from "@/shared/applicationQuestions";
import { htmlToText } from "@/shared/utils/html";
import { titleCaseSlug } from "@/shared/utils/text";

import {
  boardFetchFailed,
  fetchText,
  jobCap,
  postingFetchFailed,
  rawAttrs,
  type AtsProviderModule,
  type FetchAllOpts,
  type PostingRead,
} from "../shared";

import type { ScrapeResult, ScrapedJob } from "../../types";

// -- Workday --------------------------------------------------------------
//
// One tenant's board is served from either of two hosts, and a board URL can
// name either:
//
//   {tenant}.{shard}.myworkdayjobs.com/{locale?}/{site}
//   {shard}.myworkdaysite.com/{locale?}/recruiting/{tenant}/{site}
//
// The shard (wd1..wd108+) is an unguessable data-center marker and the site is
// a tenant-chosen, case-sensitive slug, so a board is found by reading it off a
// link — never by guessing. Both hosts back their SPA with the same
// unauthenticated endpoints, on their own origin:
//
//   POST /wday/cxs/{tenant}/{site}/jobs       — paged list
//   GET  /wday/cxs/{tenant}/{site}{externalPath}  — per-job detail
//   GET  /wday/cxs/{tenant}/questionnaire/{questionnaireId}  — apply questions
//
// Unlike Greenhouse/Lever/Ashby, the list response is summaries only — we
// fan-out per-job detail fetches to fill in rawContent. To avoid wedging on
// the long tail (Salesforce/NVIDIA each carry 1000+ openings) we cap at
// WORKDAY_MAX_DETAIL_JOBS and emit a `truncatedAt` diagnostic so the agent
// knows the result is partial.

type WorkdayBoard = {
  // Where this board's API is served: the board's own host.
  origin: string;
  tenant: string;
  site: string;
  boardUrl: string;
};

const WORKDAY_JOBS_HOST_RE = /^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/;
const WORKDAY_SITE_HOST_RE = /^wd\d+\.myworkdaysite\.com$/;
const LOCALE_SEGMENT_RE = /^[a-z]{2}-[A-Z]{2}$/;

// Reads the board — and the posting path, when the URL is one posting's — out
// of any Workday URL: a board root, a posting, or the API's own `/wday/cxs/…`
// form, on either host.
function parseWorkdayUrl(
  url: string,
): { board: WorkdayBoard; jobPath: string | null } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const jobsHost = WORKDAY_JOBS_HOST_RE.exec(host);
  if (!jobsHost && !WORKDAY_SITE_HOST_RE.test(host)) return null;
  const origin = `https://${host}`;
  const segs = u.pathname.split("/").filter(Boolean);

  const found = (tenant: string, site: string, rest: string[]) => ({
    board: {
      origin,
      tenant,
      site,
      boardUrl: jobsHost
        ? `${origin}/${site}`
        : `${origin}/recruiting/${tenant}/${site}`,
    },
    jobPath: rest[0] === "job" ? `/${rest.join("/")}` : null,
  });

  if (segs[0] === "wday" && segs[1] === "cxs") {
    const [, , tenant, site, ...rest] = segs;
    return tenant && site ? found(tenant, site, rest) : null;
  }

  let i = LOCALE_SEGMENT_RE.test(segs[0] ?? "") ? 1 : 0;
  if (jobsHost) {
    const site = segs[i];
    // A bare host, or a deep link into the SPA wrapper, isn't a board.
    if (!site || site === "wday") return null;
    return found(jobsHost[1], site, segs.slice(i + 1));
  }
  if (segs[i] !== "recruiting") return null;
  i += 1;
  const tenant = segs[i];
  const site = segs[i + 1];
  return tenant && site ? found(tenant, site, segs.slice(i + 2)) : null;
}

const WORKDAY_PAGE_LIMIT = 20;
const WORKDAY_MAX_DETAIL_JOBS = 300;
const WORKDAY_DETAIL_CONCURRENCY = 5;

type WorkdayListPosting = {
  title?: string;
  externalPath?: string;
  locationsText?: string;
  postedOn?: string;
  bulletFields?: string[];
};
type WorkdayListResponse = {
  total?: number;
  jobPostings?: WorkdayListPosting[];
};

type WorkdayPayRange = {
  minValue?: number;
  maxValue?: number;
  currency?: string;
  frequency?: { descriptor?: string };
};
type WorkdayJobPostingInfo = {
  id?: string;
  title?: string;
  jobDescription?: string;
  location?: string;
  additionalLocations?: string[];
  postedOn?: string;
  startDate?: string;
  timeType?: string;
  jobReqId?: string;
  jobPostingId?: string;
  country?: { descriptor?: string };
  remoteType?: string;
  externalUrl?: string;
  questionnaireId?: string;
  payRanges?: WorkdayPayRange[];
};
type WorkdayDetailResponse = {
  jobPostingInfo?: WorkdayJobPostingInfo;
  hiringOrganization?: { name?: string };
};

function workdayListUrl(board: WorkdayBoard): string {
  return `${board.origin}/wday/cxs/${board.tenant}/${board.site}/jobs`;
}

async function fetchAllWorkday(
  board: WorkdayBoard,
  opts?: FetchAllOpts,
): Promise<ScrapeResult> {
  const listUrl = workdayListUrl(board);
  const cap = jobCap(WORKDAY_MAX_DETAIL_JOBS, opts);

  const postings: WorkdayListPosting[] = [];
  let offset = 0;
  let total = 0;
  let listBytes = 0;
  let lastListSnippet = "";
  while (postings.length < cap) {
    const body = JSON.stringify({
      appliedFacets: {},
      limit: WORKDAY_PAGE_LIMIT,
      offset,
      searchText: "",
    });
    const res = await fetchText(listUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body,
    });
    if (!res.ok) {
      // 422 from `/wday/cxs/{tenant}/{site}/jobs` means Workday's edge accepted
      // the request shape but the tenant isn't hosted on this shard (the host
      // resolves regardless — myworkdayjobs.com is a wildcard). It is NOT a
      // verb/UA/anti-bot problem (404 = wrong site, 400 = wrong verb). So the
      // stored tenant/shard/site is wrong, or the company isn't on Workday at
      // all. The fix is re-resolving the board from the careers page, not
      // retrying — surface that so callers don't mis-attribute it to scraping.
      const hint =
        res.status === 422
          ? ` — 422 = tenant "${board.tenant}" is not served from ${board.origin} (wrong tenant/shard/site or the company isn't on Workday); re-resolve the board URL from the careers page (the shard is unguessable)`
          : "";
      return boardFetchFailed("workday list", res, hint);
    }
    listBytes += res.text.length;
    if (!lastListSnippet) lastListSnippet = res.text.slice(0, 400);
    let parsed: WorkdayListResponse;
    try {
      parsed = JSON.parse(res.text) as WorkdayListResponse;
    } catch {
      return { ok: false, error: `workday list ${listUrl}: invalid JSON` };
    }
    if (typeof parsed.total === "number") total = parsed.total;
    const batch = Array.isArray(parsed.jobPostings) ? parsed.jobPostings : [];
    if (batch.length === 0) break;
    for (const p of batch) {
      if (postings.length >= cap) break;
      postings.push(p);
    }
    if (batch.length < WORKDAY_PAGE_LIMIT) break;
    offset += WORKDAY_PAGE_LIMIT;
  }

  // Fan-out detail fetches in concurrency-capped batches.
  const jobs: ScrapedJob[] = [];
  for (let i = 0; i < postings.length; i += WORKDAY_DETAIL_CONCURRENCY) {
    const chunk = postings.slice(i, i + WORKDAY_DETAIL_CONCURRENCY);
    const settled = await Promise.allSettled(
      chunk.map((p) => fetchWorkdayDetail(board, p)),
    );
    for (const s of settled) {
      if (s.status === "fulfilled" && s.value) jobs.push(s.value);
    }
  }

  // Against what we RETURNED, not against the cap: a detail fetch that failed
  // drops a job from `jobs` without the cap ever biting, and that gap is the
  // same lie as a capped board — a posting the board still lists is missing
  // from our snapshot. Closure detection reads this to decide whether the
  // absence of a posting is evidence it came down.
  const truncated = total > jobs.length;
  return {
    ok: true,
    data: {
      companyName: titleCaseSlug(board.tenant),
      jobs,
      diagnostics: {
        provider: "workday",
        fetchedUrl: listUrl,
        pageLength: listBytes,
        pageSnippet: lastListSnippet,
        ...(truncated ? { truncatedAt: jobs.length } : {}),
      },
    },
  };
}

function workdayCompFromPayRanges(
  ranges?: WorkdayPayRange[],
): string | undefined {
  if (!ranges?.length) return undefined;
  const r = ranges[0];
  if (typeof r.minValue !== "number" && typeof r.maxValue !== "number")
    return undefined;
  const cur = r.currency || "USD";
  const freq = r.frequency?.descriptor;
  const fmt = (n?: number) =>
    typeof n === "number"
      ? n.toLocaleString("en-US", { maximumFractionDigits: 0 })
      : "?";
  const range =
    typeof r.minValue === "number" && typeof r.maxValue === "number"
      ? `${fmt(r.minValue)}–${fmt(r.maxValue)}`
      : typeof r.minValue === "number"
        ? `${fmt(r.minValue)}+`
        : `up to ${fmt(r.maxValue)}`;
  return [cur, range, freq].filter(Boolean).join(" ");
}

function workdayDetailUrl(board: WorkdayBoard, jobPath: string): string {
  return `${board.origin}/wday/cxs/${board.tenant}/${board.site}${jobPath}`;
}

async function fetchWorkdayDetail(
  board: WorkdayBoard,
  posting: WorkdayListPosting,
): Promise<ScrapedJob | null> {
  if (!posting.externalPath || !posting.title) return null;
  const read = await readWorkdayPosting(
    board,
    posting.externalPath,
    posting.title,
  );
  return read.status === "live" ? read.job : null;
}

// One posting's detail endpoint, which is also the cheapest way to ask whether
// it is still up: a taken-down posting answers 403 or 404 here.
async function readWorkdayPosting(
  board: WorkdayBoard,
  jobPath: string,
  listTitle?: string,
): Promise<PostingRead> {
  const url = workdayDetailUrl(board, jobPath);
  const res = await fetchText(url, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) return postingFetchFailed(res);
  let data: WorkdayDetailResponse;
  try {
    data = JSON.parse(res.text) as WorkdayDetailResponse;
  } catch {
    return { status: "unreachable", error: `${url}: invalid JSON` };
  }
  const info = data.jobPostingInfo;
  const title = info?.title ?? listTitle;
  if (!info || !title) return { status: "gone" };
  const sourceUrl = info.externalUrl || `${board.boardUrl}${jobPath}`;
  const locations = [info.location, ...(info.additionalLocations ?? [])].filter(
    Boolean,
  ) as string[];
  const remoteHint =
    info.remoteType && /remote/i.test(info.remoteType) ? "Remote" : null;
  const location =
    locations.length > 0
      ? [locations.join(" • "), remoteHint].filter(Boolean).join(" • ")
      : (remoteHint ?? undefined);
  const compensation = workdayCompFromPayRanges(info.payRanges);
  const parts: string[] = [];
  parts.push(title);
  const meta = [
    location,
    info.timeType,
    info.jobReqId ? `Req ${info.jobReqId}` : null,
  ]
    .filter(Boolean)
    .join(" • ");
  if (meta) parts.push(meta);
  if (compensation) parts.push(`Compensation: ${compensation}`);
  parts.push("");
  parts.push(htmlToText(info.jobDescription ?? ""));
  return {
    status: "live",
    companyName:
      data.hiringOrganization?.name?.trim() || titleCaseSlug(board.tenant),
    job: {
      title,
      sourceUrl,
      rawContent: parts.join("\n").trim(),
      location,
      employmentType: info.timeType || undefined,
      compensation,
      // jobPostingInfo carries country, startDate (real posting date — postedOn
      // is a relative "Posted Today" string), remoteType, jobReqId, etc.
      attributes: rawAttrs(info),
    },
  };
}

type WorkdayQuestion = {
  id?: string;
  body?: string;
  required?: boolean;
  type?: { descriptor?: string };
};
type WorkdayQuestionnaire = { id?: string; questions?: WorkdayQuestion[] };

async function fetchWorkdayQuestions(
  jobSourceUrl: string,
): Promise<ApplicationQuestionsEnvelope> {
  const parsed = parseWorkdayUrl(jobSourceUrl);
  if (!parsed?.jobPath) {
    return {
      status: "error",
      error: `not a recognized workday job url: ${jobSourceUrl}`,
      fetchedAt: new Date().toISOString(),
    };
  }
  const { board } = parsed;
  const detailRes = await fetchText(workdayDetailUrl(board, parsed.jobPath), {
    headers: { Accept: "application/json" },
  });
  if (!detailRes.ok) {
    return {
      status: "error",
      error: detailRes.error,
      fetchedAt: new Date().toISOString(),
    };
  }
  let detail: WorkdayDetailResponse;
  try {
    detail = JSON.parse(detailRes.text) as WorkdayDetailResponse;
  } catch {
    return {
      status: "error",
      error: "invalid JSON in workday detail",
      fetchedAt: new Date().toISOString(),
    };
  }
  const questionnaireId = detail.jobPostingInfo?.questionnaireId;
  if (!questionnaireId) {
    // No custom questions on this posting — apply flow is just resume + standard fields.
    return { status: "empty", fetchedAt: new Date().toISOString() };
  }
  // The questionnaire endpoint sits at the TENANT level — no `/{site}/` segment,
  // unlike the jobs/detail endpoints. Id comes from jobPostingInfo above.
  const qUrl = `${board.origin}/wday/cxs/${board.tenant}/questionnaire/${questionnaireId}`;
  const qRes = await fetchText(qUrl, {
    headers: { Accept: "application/json" },
  });
  if (!qRes.ok) {
    return {
      status: "error",
      error: qRes.error,
      fetchedAt: new Date().toISOString(),
    };
  }
  let qData: WorkdayQuestionnaire;
  try {
    qData = JSON.parse(qRes.text) as WorkdayQuestionnaire;
  } catch {
    return {
      status: "error",
      error: "invalid JSON in workday questionnaire",
      fetchedAt: new Date().toISOString(),
    };
  }
  const questions: ApplicationQuestion[] = [];
  for (const q of qData.questions ?? []) {
    const body = htmlToText(q.body ?? "").trim();
    if (!body) continue;
    const item: ApplicationQuestion = { question: body };
    if (q.required) item.required = true;
    if (q.type?.descriptor) item.type = q.type.descriptor;
    questions.push(item);
  }
  if (questions.length === 0)
    return { status: "empty", fetchedAt: new Date().toISOString() };
  return { status: "ok", questions, fetchedAt: new Date().toISOString() };
}

export const workday: AtsProviderModule = {
  provider: "workday",
  tenantBoards: true,
  detect(url) {
    const board = parseWorkdayUrl(url)?.board;
    if (!board) return null;
    return {
      provider: "workday",
      boardUrl: board.boardUrl,
      fetchedUrl: workdayListUrl(board),
      fetchAll: (opts) => fetchAllWorkday(board, opts),
    };
  },
  matchesQuestions(url) {
    return parseWorkdayUrl(url) !== null;
  },
  fetchQuestions(url) {
    return fetchWorkdayQuestions(url);
  },
  // The posting's last path segment: its title slug and requisition id. Links
  // to one posting vary in locale and letter case, never in that.
  postingId(url) {
    const jobPath = parseWorkdayUrl(url)?.jobPath;
    const last = jobPath?.split("/").filter(Boolean).at(-1);
    return last && last !== "job" ? last.toLowerCase() : null;
  },
  async fetchPosting(url) {
    const parsed = parseWorkdayUrl(url);
    if (!parsed?.jobPath) {
      return { status: "unreachable", error: `${url}: not a workday posting` };
    }
    return await readWorkdayPosting(parsed.board, parsed.jobPath);
  },
};
