import type {
  ApplicationQuestion,
  ApplicationQuestionsEnvelope,
} from "@/shared/applicationQuestions";
import { isRecord } from "@/shared/utils/guards";
import { decodeEntities, htmlToText } from "@/shared/utils/html";
import { titleCaseSlug } from "@/shared/utils/text";

import {
  boardFetchFailed,
  fetchText,
  jobCap,
  rawAttrs,
  type AtsProviderModule,
  type FetchAllOpts,
  type FetchFailure,
} from "../shared";

import type { ScrapeResult, ScrapedCompany, ScrapedJob } from "../../types";

const ASHBY_RE = /^https?:\/\/jobs\.ashbyhq\.com\/([^/?#]+)/i;
const ASHBY_API_RE =
  /^https?:\/\/api\.ashbyhq\.com\/posting-api\/job-board\/([^/?#]+)/i;
// -- Ashby ----------------------------------------------------------------

type AbSecondaryLocation = { location?: string };
// Shape of the PUBLIC Ashby posting API (api.ashbyhq.com/posting-api/job-board/
// {slug}). These are the REST field names — `location`, `secondaryLocations`,
// `department`, `descriptionPlain`/`descriptionHtml`, nested `compensation`.
// The hosted board's GraphQL names the same things differently (`locationName`,
// `departmentName`, `compensationTierSummary`), and a name from one read off
// the other is silently undefined, so the two shapes stay separate types.
type AbJob = {
  id: string;
  title: string;
  jobUrl: string;
  applyUrl?: string;
  department?: string;
  team?: string;
  location?: string;
  secondaryLocations?: AbSecondaryLocation[];
  employmentType?: string;
  isRemote?: boolean;
  workplaceType?: string; // "Remote" | "Hybrid" | "OnSite"
  publishedAt?: string;
  descriptionPlain?: string;
  descriptionHtml?: string;
  compensation?: {
    compensationTierSummary?: string | null;
    scrapeableCompensationSalarySummary?: string | null;
  };
};

function ashbyWorkplaceLabel(wt?: string): string | undefined {
  switch (wt) {
    case "Remote":
      return "Remote";
    case "Hybrid":
      return "Hybrid";
    case "OnSite":
      return "On-site";
    default:
      return undefined;
  }
}

// Build a human location from the primary + secondary cities plus a workplace
// suffix. `workplaceType` is authoritative for remote/hybrid/on-site; Ashby's
// `isRemote` flag is NOT — it comes back `true` even for Hybrid roles anchored
// to a city (every Notion "Hybrid" posting has isRemote=true), so trusting it
// mislabels city-based jobs as "Remote". Only fall back to isRemote when there's
// no city and no workplaceType.
function ashbyLocation(j: AbJob): string | undefined {
  const seen = new Set<string>();
  const places = [
    j.location,
    ...(j.secondaryLocations ?? []).map((s) => s?.location),
  ]
    .filter((s): s is string => Boolean(s))
    .filter((s) => {
      const k = s.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  const workplace =
    ashbyWorkplaceLabel(j.workplaceType) ??
    (places.length === 0 && j.isRemote ? "Remote" : undefined);
  const out = [...places, workplace].filter(Boolean).join(" • ");
  return out || undefined;
}

function parseAshby(data: unknown, slug: string): ScrapedCompany {
  if (!isRecord(data)) throw new Error("ashby: unexpected shape");
  const jobBoardName =
    typeof data.jobBoardName === "string"
      ? data.jobBoardName
      : titleCaseSlug(slug);
  const list = Array.isArray(data.jobs) ? (data.jobs as AbJob[]) : [];
  const jobs: ScrapedJob[] = list.map((j) => {
    const location = ashbyLocation(j);
    const compensation =
      j.compensation?.compensationTierSummary ||
      j.compensation?.scrapeableCompensationSalarySummary ||
      undefined;
    const parts: string[] = [];
    parts.push(j.title);
    const meta = [j.department, location, j.employmentType]
      .filter(Boolean)
      .join(" • ");
    if (meta) parts.push(meta);
    if (compensation) parts.push(`Compensation: ${compensation}`);
    parts.push("");
    parts.push(j.descriptionPlain ?? htmlToText(j.descriptionHtml ?? ""));
    return {
      title: j.title,
      sourceUrl: j.jobUrl,
      rawContent: parts.join("\n").trim(),
      location,
      department: j.department || undefined,
      compensation,
      employmentType: j.employmentType || undefined,
      attributes: rawAttrs(j),
    };
  });
  return { companyName: jobBoardName, jobs };
}
// -- reading a board ------------------------------------------------------
//
// The public posting API is one request for the whole board, bodies included,
// so it's tried first. An org can switch it off and keep its hosted board at
// jobs.ashbyhq.com/{slug} — the API then 404s exactly as it does for a slug
// that doesn't exist. The hosted board's own GraphQL tells the two apart and
// still lists the postings, at the cost of one request per body.

const ASHBY_GRAPHQL_URL = "https://jobs.ashbyhq.com/api/non-user-graphql";
const ASHBY_MAX_DETAIL_JOBS = 300;
const ASHBY_DETAIL_CONCURRENCY = 5;

const ASHBY_BOARD_QUERY = `
query ApiJobBoardWithTeams($organizationHostedJobsPageName: String!) {
  jobBoard: jobBoardWithTeams(organizationHostedJobsPageName: $organizationHostedJobsPageName) {
    jobPostings { id title }
  }
}`;

const ASHBY_POSTING_QUERY = `
query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) {
  jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, jobPostingId: $jobPostingId) {
    id
    title
    departmentName
    teamNames
    locationName
    secondaryLocationNames
    workplaceType
    employmentType
    descriptionHtml
    compensationTierSummary
    scrapeableCompensationSalarySummary
  }
}`;

type AshbyBoardData = {
  jobBoard?: { jobPostings?: Array<{ id?: string; title?: string }> } | null;
};
type AshbyHostedPosting = {
  id?: string;
  title?: string;
  departmentName?: string | null;
  teamNames?: string[] | null;
  locationName?: string | null;
  secondaryLocationNames?: string[] | null;
  workplaceType?: string | null;
  employmentType?: string | null;
  descriptionHtml?: string | null;
  compensationTierSummary?: string | null;
  scrapeableCompensationSalarySummary?: string | null;
};
type AshbyGraphqlBody<T> = {
  data?: T;
  errors?: Array<{ message?: string }>;
};

async function ashbyGraphql<T>(
  operationName: string,
  variables: Record<string, string>,
  query: string,
): Promise<
  { ok: true; body: AshbyGraphqlBody<T>; bytes: number } | FetchFailure
> {
  const res = await fetchText(`${ASHBY_GRAPHQL_URL}?op=${operationName}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ operationName, variables, query }),
  });
  if (!res.ok) return res;
  try {
    return {
      ok: true,
      body: JSON.parse(res.text) as AshbyGraphqlBody<T>,
      bytes: res.text.length,
    };
  } catch {
    return {
      ok: false,
      error: `${ASHBY_GRAPHQL_URL}: invalid JSON`,
      transient: false,
    };
  }
}

async function fetchAllAshby(
  slug: string,
  opts?: FetchAllOpts,
): Promise<ScrapeResult> {
  const apiUrl = `https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`;
  const res = await fetchText(apiUrl, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    return res.status === 404
      ? await fetchAshbyHostedBoard(slug, opts)
      : boardFetchFailed("ashby", res);
  }
  let data: unknown;
  try {
    data = JSON.parse(res.text);
  } catch {
    return { ok: false, error: `ashby ${apiUrl}: invalid JSON` };
  }
  return {
    ok: true,
    data: {
      ...parseAshby(data, slug),
      diagnostics: {
        provider: "ashby",
        fetchedUrl: apiUrl,
        pageLength: res.text.length,
        pageSnippet: res.text.slice(0, 400),
      },
    },
  };
}

async function fetchAshbyHostedBoard(
  slug: string,
  opts?: FetchAllOpts,
): Promise<ScrapeResult> {
  const list = await ashbyGraphql<AshbyBoardData>(
    "ApiJobBoardWithTeams",
    { organizationHostedJobsPageName: slug },
    ASHBY_BOARD_QUERY,
  );
  if (!list.ok) return boardFetchFailed("ashby hosted board", list);
  const board = list.body.data?.jobBoard;
  if (!board) {
    return { ok: false, error: `ashby: no job board named "${slug}"` };
  }
  const listed = (board.jobPostings ?? []).filter(
    (p): p is { id: string; title?: string } => typeof p.id === "string",
  );
  const capped = listed.slice(0, jobCap(ASHBY_MAX_DETAIL_JOBS, opts));

  const postings: AbJob[] = [];
  for (let i = 0; i < capped.length; i += ASHBY_DETAIL_CONCURRENCY) {
    const chunk = capped.slice(i, i + ASHBY_DETAIL_CONCURRENCY);
    const settled = await Promise.allSettled(
      chunk.map((p) => fetchAshbyHostedPosting(slug, p.id)),
    );
    for (const s of settled) {
      if (s.status === "fulfilled" && s.value) postings.push(s.value);
    }
  }

  const company = parseAshby({ jobs: postings }, slug);
  return {
    ok: true,
    data: {
      ...company,
      diagnostics: {
        provider: "ashby",
        fetchedUrl: ASHBY_GRAPHQL_URL,
        pageLength: list.bytes,
        pageSnippet: JSON.stringify(listed.slice(0, 3)),
        ...(listed.length > company.jobs.length
          ? { truncatedAt: company.jobs.length }
          : {}),
      },
    },
  };
}

// Reshaped into the posting API's row so both sources go through the one
// field mapping in parseAshby.
async function fetchAshbyHostedPosting(
  slug: string,
  jobPostingId: string,
): Promise<AbJob | null> {
  const res = await ashbyGraphql<{ jobPosting?: AshbyHostedPosting | null }>(
    "ApiJobPosting",
    { organizationHostedJobsPageName: slug, jobPostingId },
    ASHBY_POSTING_QUERY,
  );
  if (!res.ok) return null;
  const p = res.body.data?.jobPosting;
  if (!p?.title) return null;
  return {
    id: jobPostingId,
    title: p.title,
    jobUrl: `https://jobs.ashbyhq.com/${slug}/${jobPostingId}`,
    department: p.departmentName ?? undefined,
    team: p.teamNames?.[0],
    location: p.locationName ?? undefined,
    secondaryLocations: (p.secondaryLocationNames ?? []).map((location) => ({
      location,
    })),
    employmentType: p.employmentType ?? undefined,
    workplaceType: p.workplaceType ?? undefined,
    descriptionHtml: p.descriptionHtml ?? undefined,
    compensation: {
      compensationTierSummary: p.compensationTierSummary,
      scrapeableCompensationSalarySummary:
        p.scrapeableCompensationSalarySummary,
    },
  };
}

// -- application questions ------------------------------------------------
//
// Ashby's documented `jobPosting.info` API requires an org API key, which we
// don't have. The hosted job board at jobs.ashbyhq.com/<slug> is a Vite/Apollo
// SPA that fetches the form from an unauthenticated GraphQL endpoint —
// `POST /api/non-user-graphql?op=ApiJobPosting`. The query below was
// reconstructed from the SPA bundle's compiled GraphQL AST. It returns the
// whole form including custom short-answer (LongText) questions.
//
// Drift risk: it's an SPA-defined query, so the selection set can change
// without notice. If it ever stops parsing we fall back to a minimal hand-
// written query that only asks for what we actually need. If both queries
// start returning `{errors: [...]}`, here's how to re-derive ASHBY_FULL_QUERY:
//
//   1. Open any Ashby hosted apply page, view source, copy the URL of the
//      `vite-preload` <link> — that's the manifest, e.g.
//      cdn.ashbyprd.com/frontend_non_user/<hash>/.vite/manifest.json
//   2. Fetch the manifest, grab `index.html.file` (an `assets/index-*.js`
//      path under the same CDN host), download that bundle.
//   3. Grep for `value:"ApiJobPosting"` in the bundle. The match sits inside
//      a JS object-literal AST blob beginning with `{kind:"Document",
//      definitions:[{kind:"OperationDefinition",operation:"query",
//      name:{kind:"Name",value:"ApiJobPosting"}...`. Walk back to that
//      `{kind:"Document"` boundary, then walk braces forward to find the end.
//   4. The extracted blob is a valid JS expression. Eval it in Node and run
//      it through GraphQL's `print()` (or any AST printer). Drop the result
//      into ASHBY_FULL_QUERY below.
//   5. Other op names worth knowing (also in the bundle, same AST pattern):
//      ApiJobPostingForApplicationRequest, ApiOrganizationFromHostedJobsPageName,
//      ApiSubmitSingleApplicationFormAction.

const ASHBY_JOB_RE =
  /^https?:\/\/jobs\.ashbyhq\.com\/([^/?#]+)\/([0-9a-f-]{36})/i;

const ASHBY_FORM_FRAGMENTS = `
fragment JSONBoxParts on JSONBox { value }
fragment FileParts on File { id filename }
fragment FormFieldEntryParts on FormFieldEntry {
  id
  field
  fieldValue {
    ... on JSONBox { ...JSONBoxParts }
    ... on File { ...FileParts }
    ... on FileList { files { ...FileParts } }
  }
  isRequired
  descriptionHtml
  isHidden
}
fragment FormRenderParts on FormRender {
  id
  sections {
    title
    descriptionHtml
    fieldEntries { ...FormFieldEntryParts }
    isHidden
  }
  sourceFormDefinitionId
}`;

const ASHBY_FULL_QUERY = `
query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) {
  jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, jobPostingId: $jobPostingId) {
    id
    title
    applicationForm { ...FormRenderParts }
  }
}
${ASHBY_FORM_FRAGMENTS}`;

// Minimal fallback if the full query ever 4xxs from schema drift.
const ASHBY_MIN_QUERY = `
query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) {
  jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, jobPostingId: $jobPostingId) {
    id
    title
    applicationForm {
      sections {
        fieldEntries { id field isRequired isHidden }
        isHidden
      }
    }
  }
}`;

type AshbyFieldDef = {
  title?: string;
  path?: string;
  type?: string;
};
type AshbyFieldEntry = {
  id?: string;
  field?: string | AshbyFieldDef;
  isRequired?: boolean;
  isHidden?: boolean;
};
type AshbySection = {
  fieldEntries?: AshbyFieldEntry[];
  isHidden?: boolean;
};
type AshbyResponse = {
  data?: {
    jobPosting?: {
      applicationForm?: { sections?: AshbySection[] } | null;
    } | null;
  };
  errors?: Array<{ message?: string }>;
};

async function postAshbyQuery(
  slug: string,
  jobPostingId: string,
  query: string,
): Promise<AshbyResponse | { httpError: string }> {
  const res = await ashbyGraphql<AshbyResponse["data"]>(
    "ApiJobPosting",
    { organizationHostedJobsPageName: slug, jobPostingId },
    query,
  );
  return res.ok ? res.body : { httpError: res.error };
}

// An open-ended "additional information / additional attachments / anything
// else" field is the applicant's free-form pitch slot — treated by the decider
// as cover-letter-equivalent. Detected by title so it survives a provider
// modeling it as a built-in/system field, which would otherwise drop it.
function isAdditionalInfoTitle(title: string): boolean {
  return /\badditional\s+(information|attachments?|files?|materials?|documents?|comments?)\b|\banything\s+else\b/i.test(
    title,
  );
}

async function fetchAshbyQuestions(
  jobSourceUrl: string,
): Promise<ApplicationQuestionsEnvelope> {
  const m = jobSourceUrl.match(ASHBY_JOB_RE);
  if (!m) {
    return {
      status: "error",
      error: `not a recognized ashby job url: ${jobSourceUrl}`,
      fetchedAt: new Date().toISOString(),
    };
  }
  const [, rawSlug, jobPostingId] = m;
  // Org names with spaces arrive URL-encoded ("The%20Browser%20Company"); the
  // GraphQL variable wants the plain name, and the encoded form finds nothing.
  let slug = rawSlug;
  try {
    slug = decodeURIComponent(rawSlug);
  } catch {
    // Malformed escape — query with the slug as given.
  }
  try {
    let json = await postAshbyQuery(slug, jobPostingId, ASHBY_FULL_QUERY);
    if ("httpError" in json) {
      return {
        status: "error",
        error: json.httpError,
        fetchedAt: new Date().toISOString(),
      };
    }
    if (json.errors?.length) {
      // Try the minimal selection set in case the full query has drifted.
      json = await postAshbyQuery(slug, jobPostingId, ASHBY_MIN_QUERY);
      if ("httpError" in json) {
        return {
          status: "error",
          error: json.httpError,
          fetchedAt: new Date().toISOString(),
        };
      }
      if (json.errors?.length) {
        return {
          status: "error",
          error: `graphql: ${json.errors.map((e) => e.message ?? "?").join("; ")}`,
          fetchedAt: new Date().toISOString(),
        };
      }
    }
    // No posting at all is a lookup that failed, not a form with no
    // questions — "empty" is cached for good, so only a posting that loaded
    // without a form may claim it.
    if (!json.data?.jobPosting) {
      return {
        status: "error",
        error: `ashby returned no posting for ${slug}/${jobPostingId}`,
        fetchedAt: new Date().toISOString(),
      };
    }
    const form = json.data.jobPosting.applicationForm;
    if (!form) return { status: "empty", fetchedAt: new Date().toISOString() };

    const questions: ApplicationQuestion[] = [];
    for (const section of form.sections ?? []) {
      if (section.isHidden) continue;
      for (const fe of section.fieldEntries ?? []) {
        if (fe.isHidden) continue;
        let field: AshbyFieldDef;
        try {
          field =
            typeof fe.field === "string"
              ? (JSON.parse(fe.field) as AshbyFieldDef)
              : (fe.field ?? {});
        } catch {
          continue;
        }
        const title = decodeEntities(field.title ?? "").trim();
        // Skip Ashby's built-in fields (name, email, resume, phone, location,
        // etc). EXCEPTION: an open-ended "additional information / additional
        // attachments / anything else you'd like us to know" field — even when
        // Ashby models it as a system field — is the applicant's free-form pitch
        // slot. Surface it so the decider can draft a cover-letter-style answer
        // instead of silently dropping it (the Snowflake "missed additional
        // attachments" report).
        if (
          typeof field.path === "string" &&
          field.path.startsWith("_systemfield_") &&
          !isAdditionalInfoTitle(title)
        ) {
          continue;
        }
        if (!title) continue;
        const q: ApplicationQuestion = { question: title };
        if (fe.isRequired) q.required = true;
        if (field.type) q.type = field.type;
        questions.push(q);
      }
    }
    if (questions.length === 0) {
      return { status: "empty", fetchedAt: new Date().toISOString() };
    }
    return { status: "ok", questions, fetchedAt: new Date().toISOString() };
  } catch (err) {
    return {
      status: "error",
      error: err instanceof Error ? err.message : String(err),
      fetchedAt: new Date().toISOString(),
    };
  }
}

export const ashby: AtsProviderModule = {
  provider: "ashby",
  tenantBoards: true,
  detect(url) {
    const m = url.match(ASHBY_RE) ?? url.match(ASHBY_API_RE);
    if (!m) return null;
    const slug = m[1];
    return {
      provider: "ashby",
      boardUrl: `https://jobs.ashbyhq.com/${slug}`,
      fetchedUrl: `https://api.ashbyhq.com/posting-api/job-board/${slug}`,
      fetchAll: (opts) => fetchAllAshby(slug, opts),
    };
  },
  matchesQuestions(url) {
    return ASHBY_RE.test(url) || ASHBY_API_RE.test(url);
  },
  fetchQuestions(url) {
    return fetchAshbyQuestions(url);
  },
  postingId(url) {
    return url.match(ASHBY_JOB_RE)?.[2]?.toLowerCase() ?? null;
  },
};
