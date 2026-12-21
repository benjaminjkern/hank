// Offline regression for the scraper's pure decisions: does an array of
// objects look like a list of job postings and which key holds what, whose
// board is this, which postings belong to it, which board does a URL or a
// careers page point at, and does a company's reader still belong to the board
// it is being pointed at?
//
// No network, no DB, no LLM, no `.env` — free to run, and the fastest signal we
// have on the piece where a mistake is SILENT. A false positive here doesn't
// error; it produces a scrape full of navigation links that looks like a
// working board, so the negative cases below matter at least as much as the
// positive ones.
//
//   pnpm ats:jobshape

import { companyBoardFields } from "../../src/server/entities/companies/companyBoardFields";
import {
  detectAts,
  findEmbeddedBoards,
  resolvePostingUrl,
} from "../../src/server/platform/scrape/ats";
import { greenhouse } from "../../src/server/platform/scrape/ats/providers/greenhouse";
import { workable } from "../../src/server/platform/scrape/ats/providers/workable";
import { harvestBlobs } from "../../src/server/platform/scrape/generic/blobs";
import { parseFeedItems } from "../../src/server/platform/scrape/generic/feed";
import {
  findJobArray,
  looksLikeJobArray,
  type JobKeyMapping,
} from "../../src/server/platform/scrape/generic/jobShape";
import { outlineOf } from "../../src/server/platform/scrape/generic/outline";
import { boardPathScope } from "../../src/server/platform/scrape/generic/sitemap";
import {
  boardIdentifiesCompany,
  boardNamesCompany,
  hostNamesCompany,
} from "../../src/server/platform/scrape/recipe/boardIdentity";
import { findElements } from "../../src/server/platform/scrape/recipe/fields";
import { validateRecipeRun } from "../../src/server/platform/scrape/recipe/validate";
import { pageTitleOf } from "../../src/server/platform/scrape/recipe/verifyBoardIdentity";

import type { BoardRecipe } from "../../src/server/platform/scrape/recipe/types";
import type { ScrapedJob } from "../../src/server/platform/scrape/types";

type Case = {
  name: string;
  // What the detector is handed: a bare array, or a nested blob to search.
  value: unknown;
  search?: "array" | "blob";
  expect: "accept" | "reject";
  // Asserted only on accept, and only for the keys named.
  keys?: Partial<JobKeyMapping>;
  // Asserted only on accept: dot path of the winning array within a blob.
  path?: string;
};

// A believable posting row, varied enough that distinctness checks pass.
function jobs(n: number, over: Partial<Record<string, unknown>> = {}) {
  const titles = [
    "Senior Backend Engineer",
    "Staff Product Designer",
    "Engineering Manager, Payments",
    "Data Scientist II",
    "Site Reliability Engineer",
    "Technical Writer",
    "Solutions Architect",
    "Security Engineer",
  ];
  return Array.from({ length: n }, (_, i) => ({
    id: `req-${1000 + i}`,
    title: titles[i % titles.length] + (i >= titles.length ? ` ${i}` : ""),
    absolute_url: `https://boards.example.com/acme/jobs/${1000 + i}`,
    location: { name: i % 2 === 0 ? "Remote — US" : "Berlin, DE" },
    department: i % 3 === 0 ? "Engineering" : "Design",
    ...over,
  }));
}

const CASES: Case[] = [
  // -- accepts ---------------------------------------------------------------
  {
    name: "greenhouse-shaped rows",
    value: jobs(8),
    expect: "accept",
    keys: { title: "title", identity: "absolute_url", identityIsUrl: true },
  },
  {
    name: "opaque id + slug, no url column",
    value: Array.from({ length: 6 }, (_, i) => ({
      id: 40_000 + i,
      name: `Product Manager ${i}`,
      slug: `product-manager-${i}`,
      city: "London",
      employmentType: "Full-time",
    })),
    expect: "accept",
    keys: { title: "name", identityIsUrl: false },
  },
  {
    name: "long descriptions are the corroborating signal on their own",
    value: Array.from({ length: 4 }, (_, i) => ({
      jobId: `J-${i}`,
      jobTitle: `Analyst ${i}`,
      url: `https://x.example.com/j/${i}`,
      description: `We are looking for an analyst. ${"Responsibilities include reporting and modelling. ".repeat(6)}`,
    })),
    expect: "accept",
    keys: { title: "jobTitle", description: "description" },
  },
  {
    name: "exactly two postings (the MIN_REAL_JOBS floor)",
    value: jobs(2),
    expect: "accept",
  },
  {
    name: "nested location object maps to its text leaf",
    value: jobs(5),
    expect: "accept",
    keys: { location: "location" },
  },

  // -- rejects ---------------------------------------------------------------
  {
    name: "nav menu — titles are site chrome",
    value: [
      { name: "Home", href: "/" },
      { name: "About", href: "/about" },
      { name: "Careers", href: "/careers" },
      { name: "Contact", href: "/contact" },
      { name: "Blog", href: "/blog" },
    ],
    expect: "reject",
  },
  {
    name: "department filter list — no corroborating column, thin objects",
    value: [
      { id: 1, name: "Engineering" },
      { id: 2, name: "Design" },
      { id: 3, name: "Sales" },
      { id: 4, name: "Marketing" },
    ],
    expect: "reject",
  },
  {
    name: "breadcrumbs",
    value: [
      { position: 1, name: "Home", item: "https://x.com/" },
      { position: 2, name: "Jobs", item: "https://x.com/jobs" },
    ],
    expect: "reject",
  },
  {
    name: "array of bare strings",
    value: ["Engineering", "Design", "Sales", "Marketing"],
    expect: "reject",
  },
  {
    name: "single posting — a template 'Open Application' entry",
    value: jobs(1),
    expect: "reject",
  },
  {
    name: "every title identical",
    value: Array.from({ length: 5 }, (_, i) => ({
      title: "Open Application",
      url: `https://x.example.com/${i}`,
      location: "Remote",
    })),
    expect: "reject",
  },
  {
    name: "repeated titles below the distinctness floor",
    value: Array.from({ length: 10 }, (_, i) => ({
      title: i < 8 ? "Software Engineer" : `Designer ${i}`,
      url: `https://x.example.com/${i}`,
      location: "Remote",
    })),
    expect: "reject",
  },
  {
    name: "duplicate ids — identity column doesn't identify",
    value: Array.from({ length: 6 }, (_, i) => ({
      title: `Engineer ${i}`,
      id: "same",
      location: "Remote",
    })),
    expect: "reject",
  },
  {
    name: "titles are URLs — a link list, not a board",
    value: Array.from({ length: 5 }, (_, i) => ({
      title: `https://x.example.com/page-${i}`,
      url: `https://x.example.com/page-${i}`,
      location: "Remote",
    })),
    expect: "reject",
  },
  {
    name: "no title-ish column at all",
    value: Array.from({ length: 5 }, (_, i) => ({
      ref: `A${i}`,
      url: `https://x.example.com/${i}`,
      city: "Berlin",
    })),
    expect: "reject",
  },
  {
    name: "short summaries don't corroborate (card subtitles, not bodies)",
    value: Array.from({ length: 5 }, (_, i) => ({
      title: `Role ${i} Engineer`,
      url: `https://x.example.com/${i}`,
      summary: "Join our team",
    })),
    expect: "reject",
  },
  {
    name: "empty array",
    value: [],
    expect: "reject",
  },

  // -- blob search -----------------------------------------------------------
  {
    name: "__NEXT_DATA__ holding both a nav array and the board",
    search: "blob",
    value: {
      props: {
        pageProps: {
          nav: [
            { name: "Home", href: "/" },
            { name: "About", href: "/about" },
            { name: "Careers", href: "/careers" },
          ],
          jobs: jobs(12),
        },
      },
    },
    expect: "accept",
    path: "props.pageProps.jobs",
    keys: { title: "title", identity: "absolute_url" },
  },
  {
    name: "board nested under a paginated envelope",
    search: "blob",
    value: { data: { results: jobs(5), meta: { total: 5 } } },
    expect: "accept",
    path: "data.results",
  },
  {
    name: "blob with nothing job-shaped in it",
    search: "blob",
    value: {
      props: { pageProps: { locales: ["en", "de"], flags: { beta: true } } },
    },
    expect: "reject",
  },
];

// Feed + blob extraction have their own small fixtures, since they're the
// front half of the same pipeline and equally offline.
const RSS_FIXTURE = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <title>Acme Jobs</title>
  <item>
    <title>Senior Backend Engineer</title>
    <link>https://acme.example.com/jobs/senior-backend-engineer</link>
    <description><![CDATA[<p>We need a backend engineer. ${"Details follow. ".repeat(15)}</p>]]></description>
    <location>Remote — US</location>
  </item>
  <item>
    <title>Staff Product Designer</title>
    <link>https://acme.example.com/jobs/staff-product-designer</link>
    <description><![CDATA[<p>We need a designer. ${"Details follow. ".repeat(15)}</p>]]></description>
    <location>Berlin, DE</location>
  </item>
  <item>
    <title>Data Scientist</title>
    <link>https://acme.example.com/jobs/data-scientist</link>
    <description><![CDATA[<p>We need a scientist. ${"Details follow. ".repeat(15)}</p>]]></description>
    <location>Remote — EU</location>
  </item>
</channel></rss>`;

const NEXT_DATA_FIXTURE = `<!doctype html><html><body>
<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
  props: { pageProps: { jobs: jobs(4) } },
})}</script>
<script>window.__NUXT__ = {"state":{"openings":${JSON.stringify(jobs(3))}}};</script>
</body></html>`;

// The multi-tenant guard. A sitemap lives at the ORIGIN, but on a VC or
// accelerator job board one PATH is one company — so a board scoped to a path
// must never collect its neighbours' postings. Both of these were observed
// filing another company's jobs under the wrong company before the scope
// existed, so they're pinned here.
const SCOPE_CASES: Array<{ url: string; expect: string }> = [
  // Host is the company and the board is AT the origin → no siblings to steal
  // from, so the whole origin is in scope.
  { url: "https://jobs.wordpress.net/", expect: "/" },
  { url: "https://careers.example.com", expect: "/" },
  // A single path segment is genuinely ambiguous — it's a section of the
  // company's own site here, but a tenant on `board.com/acme`. It scopes,
  // because the two failure modes are not symmetric: scoping too tightly makes
  // this tier decline and the others still try, while scoping too loosely files
  // someone else's postings under this company and nothing later notices.
  { url: "https://example.com/careers", expect: "/careers/" },
  // Multi-tenant. The tenant segment is LAST here and MIDDLE in the next one —
  // which is why the scope is the board's whole path and never a parent of it.
  {
    url: "https://jobs.madrona.com/companies/fixie-ai",
    expect: "/companies/fixie-ai/",
  },
  {
    url: "https://www.ycombinator.com/companies/shaped/jobs",
    expect: "/companies/shaped/jobs/",
  },
  { url: "not a url", expect: "/" },
];

function runScopeChecks(): { pass: number; fail: number } {
  let pass = 0;
  let fail = 0;
  for (const c of SCOPE_CASES) {
    const got = boardPathScope(c.url);
    if (got === c.expect) {
      pass++;
      console.log(`  PASS  ${c.url} → ${got}`);
    } else {
      fail++;
      console.log(`  FAIL  ${c.url} → ${got}, expected ${c.expect}`);
    }
  }
  return { pass, fail };
}

// The aggregator guard. Every URL here came out of a real backfill run — the
// rejected ones were stored as working readers before this existed, and one of
// them was filing other employers' jobs under a watchlisted company.
const IDENTITY_CASES: Array<{
  name: string;
  url: string;
  samples?: string[];
  // What the board's own page is titled.
  title?: string;
  accept: boolean;
}> = [
  { name: "Betches Media", url: "https://careers.betches.com/", accept: true },
  { name: "Liner", url: "https://liner.com/careers/jobs", accept: true },
  {
    name: "Uber",
    url: "https://www.uber.com/global/en/careers/list/",
    accept: true,
  },
  // The host is a job-board host, but the PATH names the company, which is what
  // a per-company section on a shared host looks like.
  {
    name: "The Female Quotient",
    url: "https://jenniejohnson.com/company/the-female-quotient",
    accept: true,
  },
  // Company site fronting Ashby: the postings live on a host that never
  // mentions the company, and that's normal — the ATS carve-out covers it.
  {
    name: "Shade Inc.",
    url: "https://shade.inc/careers",
    samples: ["https://jobs.ashbyhq.com/shade-inc/abc"],
    accept: true,
  },
  {
    name: "Sourcegraph",
    url: "https://boards.greenhouse.io/sourcegraph91",
    samples: ["https://boards.greenhouse.io/sourcegraph91/jobs/1"],
    accept: true,
  },
  // THE FAILURE THIS EXISTS FOR: a LatAm aggregator listing many employers.
  // Same host, postings under the board's own path, distinct URLs, real titles
  // — every other check passes, and the jobs belong to other companies.
  {
    name: "Whym",
    url: "https://worklatam.com/jobs",
    samples: ["https://worklatam.com/jobs/532869450-customer-support"],
    accept: false,
  },
  {
    name: "Acme",
    url: "https://jobs.example-aggregator.com/jobs",
    accept: false,
  },
  // One company's page on a multi-tenant board: the address is an account id,
  // and the page's own title is the only place the company is named.
  {
    name: "Downtown Seattle Association",
    url: "https://recruiting.paylocity.com/Recruiting/Jobs/All/a2b85506-9b07-4508-bd3f-e7c371da4f68",
    title: "Downtown Seattle Association - Job Opportunities",
    accept: true,
  },
  // A title has to carry the WHOLE name. One word of it turns up by
  // coincidence on a board that lists everyone in town, and a parent's board
  // carries the parent's name, not the sub-brand's.
  {
    name: "Downtown Seattle Association",
    url: "https://jobs.example-aggregator.com/jobs",
    title: "Seattle Jobs - every employer hiring in Seattle",
    accept: false,
  },
  {
    name: "Meta Reality Labs",
    url: "https://careers.example-parent.com/jobs",
    title: "Meta Careers",
    accept: false,
  },
  {
    name: "Whym",
    url: "https://worklatam.com/jobs",
    title: "Work LatAm | Remote jobs in Latin America",
    accept: false,
  },
];

function runIdentityChecks(): { pass: number; fail: number } {
  let pass = 0;
  let fail = 0;
  for (const c of IDENTITY_CASES) {
    const r = boardIdentifiesCompany({
      companyName: c.name,
      boardUrl: c.url,
      ...(c.samples ? { sampleJobUrls: c.samples } : {}),
      ...(c.title ? { pageTitle: c.title } : {}),
    });
    const where = c.title ? ` (titled "${c.title}")` : "";
    if (r.ok === c.accept) {
      pass++;
      console.log(
        `  PASS  ${c.name}${where} — ${r.ok ? "accepted" : "rejected"}`,
      );
    } else {
      fail++;
      console.log(
        `  FAIL  ${c.name}${where} — ${r.ok ? "accepted" : "rejected"}, expected ${c.accept ? "accept" : "reject"}`,
      );
    }
  }
  const TITLE_CASES: Array<{ html: string; title: string | null }> = [
    {
      html: "<html><head><title>\n  Acme &amp; Co - Careers\n</title></head></html>",
      title: "Acme & Co - Careers",
    },
    { html: "<html><head><title></title></head><body/></html>", title: null },
    { html: '{"jobs":[]}', title: null },
  ];
  for (const c of TITLE_CASES) {
    const got = pageTitleOf(c.html);
    if (got === c.title) {
      pass++;
      console.log(`  PASS  page title → ${JSON.stringify(got)}`);
    } else {
      fail++;
      console.log(
        `  FAIL  page title → ${JSON.stringify(got)}, expected ${JSON.stringify(c.title)}`,
      );
    }
  }
  return { pass, fail };
}

// The own-host rule. A yes here WAIVES the validator's domain and path checks,
// so the rejects are the half that matters: a sub-brand on its parent's site,
// a tenant on a shared board, and a name the host only abbreviates must all
// stay held to the board's own path.
const OWN_HOST_CASES: Array<{ name: string; url: string; own: boolean }> = [
  { name: "Agratas", url: "https://careers.agratas.com/jobs/1", own: true },
  {
    name: "Joby Aviation",
    url: "https://careers-jobyaviation.icims.com/jobs/1",
    own: true,
  },
  { name: "Pricefx", url: "https://www.pricefx.com/careers/role", own: true },
  // An acronym in the name counts only as a whole host label.
  {
    name: "Electronic Arts (EA)",
    url: "https://jobs.ea.com/en_US/careers/JobDetail/1",
    own: true,
  },
  {
    name: "Electronic Arts (EA)",
    url: "https://www.teamwork.com/careers/1",
    own: false,
  },
  {
    name: "Fixie AI",
    url: "https://jobs.madrona.com/companies/fixie-ai",
    own: false,
  },
  {
    name: "Meta Reality Labs",
    url: "https://www.metacareers.com/jobs/1",
    own: false,
  },
  // The host abbreviates the name, which reads the same as someone else's.
  {
    name: "Battery Innovation Center",
    url: "https://www.bicindiana.com/careers",
    own: false,
  },
  { name: "TaiSan", url: "https://jobs.gohire.io/taisan-abc/role", own: false },
  { name: "Whym", url: "https://worklatam.com/jobs/1", own: false },
];

function runOwnHostChecks(): { pass: number; fail: number } {
  let pass = 0;
  let fail = 0;
  for (const c of OWN_HOST_CASES) {
    const got = hostNamesCompany(c.url, c.name);
    const host = new URL(c.url).host;
    if (got === c.own) {
      pass++;
      console.log(
        `  PASS  ${c.name} on ${host} — ${got ? "own host" : "not theirs alone"}`,
      );
    } else {
      fail++;
      console.log(
        `  FAIL  ${c.name} on ${host} — ${got ? "own host" : "not theirs alone"}, expected ${c.own ? "own host" : "not theirs alone"}`,
      );
    }
  }
  return { pass, fail };
}

// Whether a board that READS mentions the company being hunted — in its address
// or in the name it gives itself. The answer is only ever advice to the URL
// hunter, so both directions cost something: a miss on a board that plainly is
// theirs spends a turn re-checking it, and a hit on someone else's says nothing
// when it should have said "look again".
const BOARD_NAME_CASES: Array<{
  name: string;
  url: string;
  boardSays?: string;
  named: boolean;
}> = [
  {
    name: "Hightouch",
    url: "https://jobs.ashbyhq.com/hightouch-inc",
    named: true,
  },
  // The slug is an abbreviation; the board's own name carries it.
  {
    name: "Runway",
    url: "https://jobs.ashbyhq.com/rw-ml",
    boardSays: "Runway ML",
    named: true,
  },
  {
    name: "Hugging Face",
    url: "https://apply.workable.com/huggingface",
    named: true,
  },
  // Nothing in the name is distinctive enough to look for, so nothing is said.
  { name: "IBM", url: "https://boards.greenhouse.io/acme", named: true },
  {
    name: "Global Media Group",
    url: "https://jobs.lever.co/acme",
    named: true,
  },
  // A sibling brand's board, and a parent's: both read fine and neither
  // mentions the company that was asked about.
  {
    name: "Instagram",
    url: "https://www.metacareers.com/jobs",
    boardSays: "Meta",
    named: false,
  },
  {
    name: "Arbor Financial",
    url: "https://jobs.ashbyhq.com/timberline",
    boardSays: "Timberline Forestry",
    named: false,
  },
];

function runBoardNameChecks(): { pass: number; fail: number } {
  let pass = 0;
  let fail = 0;
  for (const c of BOARD_NAME_CASES) {
    const got = boardNamesCompany({
      companyName: c.name,
      boardUrl: c.url,
      ...(c.boardSays ? { boardCompanyName: c.boardSays } : {}),
    });
    const said = (named: boolean) => (named ? "named" : "not named");
    if (got === c.named) {
      pass++;
      console.log(`  PASS  ${c.name} on ${c.url} — ${said(got)}`);
    } else {
      fail++;
      console.log(
        `  FAIL  ${c.name} on ${c.url} — ${said(got)}, expected ${said(c.named)}`,
      );
    }
  }
  return { pass, fail };
}

// What writing a company's board URL does to its reader link. A reader is what
// was learned about ONE board, so it survives only a rewrite of that same
// board; pointed anywhere else, the link has to go.
const READER_LINK_CASES: Array<{
  what: string;
  sourceUrl: string;
  currentReaderMatchKey: string | null;
  keepsReader: boolean;
}> = [
  {
    what: "the board the reader was learned for",
    sourceUrl: "https://acme.com/careers/open-roles",
    currentReaderMatchKey: "https://acme.com/careers",
    keepsReader: true,
  },
  {
    what: "the same board, spelled in another case",
    sourceUrl: "https://Acme.com/Careers",
    currentReaderMatchKey: "https://acme.com/careers",
    keepsReader: true,
  },
  {
    what: "a move from their own site to a wired board",
    sourceUrl: "https://jobs.ashbyhq.com/acme",
    currentReaderMatchKey: "https://acme.com/careers",
    keepsReader: false,
  },
  {
    what: "another page on the same host",
    sourceUrl: "https://acme.com/jobs",
    currentReaderMatchKey: "https://acme.com/careers",
    keepsReader: false,
  },
  {
    what: "a company with no reader yet",
    sourceUrl: "https://acme.com/careers",
    currentReaderMatchKey: null,
    keepsReader: false,
  },
];

function runReaderLinkChecks(): { pass: number; fail: number } {
  let pass = 0;
  let fail = 0;
  for (const c of READER_LINK_CASES) {
    const fields = companyBoardFields(c);
    const keeps = !("boardReaderId" in fields);
    const said = (k: boolean) => (k ? "link kept" : "link cleared");
    if (keeps === c.keepsReader) {
      pass++;
      console.log(`  PASS  ${c.what} — ${said(keeps)}`);
    } else {
      fail++;
      console.log(
        `  FAIL  ${c.what} — ${said(keeps)}, expected ${said(c.keepsReader)}`,
      );
    }
  }
  return { pass, fail };
}

// Which postings a learned reader may file under a company. The recipe itself
// is irrelevant to these checks beyond not being list-only.
const ANY_RECIPE: BoardRecipe = {
  version: 1,
  list: { kind: "html", url: "https://example.com", rowSelector: "a" },
  itemsPath: "",
  fields: { title: { selector: "a" }, sourceUrl: { selector: "a" } },
};

function postingsAt(urls: string[]): ScrapedJob[] {
  return urls.map((sourceUrl, i) => ({
    title: `Engineer ${["One", "Two", "Three", "Four"][i % 4]} ${i}`,
    sourceUrl,
    rawContent:
      "Design, build and operate the systems behind our product with a small team.",
  }));
}

const VALIDATION_CASES: Array<{
  name: string;
  boardUrl: string;
  companyName?: string;
  postings: string[];
  accept: boolean;
}> = [
  {
    name: "postings under the board's own path",
    boardUrl: "https://example.com/careers",
    postings: [
      "https://example.com/careers/a",
      "https://example.com/careers/b",
    ],
    accept: true,
  },
  // The company's whole site is theirs, so a posting outside the careers
  // section is still their posting.
  {
    name: "own host, postings outside the board's path",
    boardUrl: "https://www.agratas.com/careers",
    companyName: "Agratas",
    postings: [
      "https://www.agratas.com/job/cell-engineer",
      "https://www.agratas.com/job/process-engineer",
    ],
    accept: true,
  },
  {
    name: "own host on a different domain than the board",
    boardUrl: "https://www.jobyaviation.com/careers",
    companyName: "Joby Aviation",
    postings: [
      "https://careers-jobyaviation.icims.com/jobs/1/job",
      "https://careers-jobyaviation.icims.com/jobs/2/job",
    ],
    accept: true,
  },
  // Without a name there is nothing to say whose host it is.
  {
    name: "same postings with no company name",
    boardUrl: "https://www.agratas.com/careers",
    postings: [
      "https://www.agratas.com/job/cell-engineer",
      "https://www.agratas.com/job/process-engineer",
    ],
    accept: false,
  },
  // A tenant on a shared board: the neighbours' postings are one path over.
  {
    name: "shared host, postings outside the tenant's path",
    boardUrl: "https://jobs.madrona.com/companies/fixie-ai",
    companyName: "Fixie AI",
    postings: [
      "https://jobs.madrona.com/companies/other-co/jobs/1",
      "https://jobs.madrona.com/companies/other-co/jobs/2",
    ],
    accept: false,
  },
  {
    name: "postings on an unrelated host",
    boardUrl: "https://example.com/careers",
    companyName: "Example",
    postings: [
      "https://worklatam.com/jobs/1-support",
      "https://worklatam.com/jobs/2-sales",
    ],
    accept: false,
  },
];

function runValidationChecks(): { pass: number; fail: number } {
  let pass = 0;
  let fail = 0;
  for (const c of VALIDATION_CASES) {
    const r = validateRecipeRun(
      postingsAt(c.postings),
      ANY_RECIPE,
      c.boardUrl,
      c.companyName,
    );
    if (r.ok === c.accept) {
      pass++;
      console.log(`  PASS  ${c.name} — ${r.ok ? "accepted" : "rejected"}`);
    } else {
      fail++;
      console.log(
        `  FAIL  ${c.name} — ${r.ok ? "accepted" : `rejected (${r.errors.join("; ")})`}, expected ${c.accept ? "accept" : "reject"}`,
      );
    }
  }
  return { pass, fail };
}

// A posting needs something to read. A title mapped into the body clears the
// length bar without being one — unless the recipe says the board publishes no
// body, in which case the title line is all there is.
const BODY_CASES: Array<{
  name: string;
  listOnly?: boolean;
  body: (title: string) => string;
  accept: boolean;
}> = [
  {
    name: "body is the posting's description",
    body: () =>
      "Design, build and operate the systems behind our product with a small team.",
    accept: true,
  },
  {
    name: "body only repeats the title",
    body: (title) => `  ${title.toUpperCase()}  `,
    accept: false,
  },
  {
    name: "body repeats the title on a list-only board",
    listOnly: true,
    body: (title) => title,
    accept: true,
  },
];

function runBodyChecks(): { pass: number; fail: number } {
  let pass = 0;
  let fail = 0;
  for (const c of BODY_CASES) {
    const postings = [1, 2, 3].map((n) => {
      const title = `Senior Backend Engineer, Payments Platform (Remote) ${n}`;
      return {
        title,
        sourceUrl: `https://example.com/careers/${n}`,
        rawContent: c.body(title),
      };
    });
    const r = validateRecipeRun(
      postings,
      { ...ANY_RECIPE, ...(c.listOnly ? { listOnly: true } : {}) },
      "https://example.com/careers",
    );
    if (r.ok === c.accept) {
      pass++;
      console.log(`  PASS  ${c.name} — ${r.ok ? "accepted" : "rejected"}`);
    } else {
      fail++;
      console.log(
        `  FAIL  ${c.name} — ${r.ok ? "accepted" : `rejected (${r.errors.join("; ")})`}, expected ${c.accept ? "accept" : "reject"}`,
      );
    }
  }
  return { pass, fail };
}

// A store keyed by id has no array to show a row of, so its key names are the
// only description of what it holds — they have to survive the depth limit.
function runOutlineChecks(): { pass: number; fail: number } {
  const outline = outlineOf({
    props: {
      pageProps: {
        apolloState: {
          data: {
            "JobListing:1": { id: 1, title: "Engineer" },
            "Startup:2": { name: "Acme" },
          },
        },
      },
    },
  });
  const wanted = ["JobListing:1: {… 2 keys}", "Startup:2: {… 1 keys}"];
  const missing = wanted.filter((line) => !outline.includes(line));
  if (missing.length === 0) {
    console.log("  PASS  keys past the depth limit keep their names");
    return { pass: 1, fail: 0 };
  }
  console.log(
    `  FAIL  keys past the depth limit keep their names — missing ${missing.join(", ")}`,
  );
  return { pass: 0, fail: 1 };
}

// Rows selected by where they link. `data-href` must not satisfy a test on
// `href`, and a quoted value reads the same as a bare one.
const SELECTOR_FIXTURE = `<ul>
  <li><a class="x" href="/jobs/1-engineer">Engineer</a></li>
  <li><a class="x" href="/jobs/2-designer">Designer</a></li>
  <li><a class="x" href="/company/acme">Acme</a></li>
  <li><a class="x" data-href="/jobs/9" href="/about">About</a></li>
  <li><div data-page="{}" type="job">row</div></li>
</ul>`;

const SELECTOR_CASES: Array<{ selector: string; matches: number }> = [
  { selector: "a[href^=/jobs/]", matches: 2 },
  { selector: 'a[href^="/jobs/"]', matches: 2 },
  { selector: "a[href*=company]", matches: 1 },
  { selector: "li a.x[href*=/jobs/]", matches: 2 },
  { selector: "a[href]", matches: 4 },
  { selector: "div[data-page]", matches: 1 },
  { selector: 'div[type="job"]', matches: 1 },
  { selector: "div[type=role]", matches: 0 },
];

function runSelectorChecks(): { pass: number; fail: number } {
  let pass = 0;
  let fail = 0;
  for (const c of SELECTOR_CASES) {
    const got = findElements(SELECTOR_FIXTURE, c.selector).length;
    if (got === c.matches) {
      pass++;
      console.log(`  PASS  ${c.selector} — ${got}`);
    } else {
      fail++;
      console.log(`  FAIL  ${c.selector} — ${got}, expected ${c.matches}`);
    }
  }
  return { pass, fail };
}

// Every shape of URL that names a board resolves to that board's one canonical
// address — a posting, an embed script and a locale-prefixed page included.
// `null` = no wired provider owns it.
const DETECT_CASES: Array<{ url: string; board: string | null }> = [
  {
    url: "https://snapchat.wd1.myworkdayjobs.com/en-US/snap/job/x/y_R1",
    board: "https://snapchat.wd1.myworkdayjobs.com/snap",
  },
  {
    url: "https://wd1.myworkdaysite.com/recruiting/snapchat/snap",
    board: "https://wd1.myworkdaysite.com/recruiting/snapchat/snap",
  },
  {
    url: "https://wd1.myworkdaysite.com/en-US/recruiting/snapchat/snap/job/Los-Angeles/Engineer_R1",
    board: "https://wd1.myworkdaysite.com/recruiting/snapchat/snap",
  },
  {
    url: "https://bayer.eightfold.ai/careers?query=engineer",
    board: "https://bayer.eightfold.ai/careers",
  },
  {
    url: "https://jobs.netflix.com/",
    board: "https://netflix.eightfold.ai/careers",
  },
  {
    url: "https://explore.jobs.netflix.net/careers/job/790298012345",
    board: "https://netflix.eightfold.ai/careers",
  },
  // The vendor's own marketing site is not a tenant.
  { url: "https://www.eightfold.ai/careers", board: null },
  {
    url: "https://ats.rippling.com/voltaiq-careers",
    board: "https://ats.rippling.com/voltaiq-careers/jobs",
  },
  {
    url: "https://ats.rippling.com/en-GB/e-zinc/jobs/abc",
    board: "https://ats.rippling.com/e-zinc/jobs",
  },
  {
    url: "https://boards.greenhouse.io/embed/job_board/js?for=acme",
    board: "https://boards.greenhouse.io/acme",
  },
  {
    url: "https://job-boards.greenhouse.io/embed/job_app?for=acme&token=123",
    board: "https://boards.greenhouse.io/acme",
  },
  // An embed with no tenant names no board.
  { url: "https://boards.greenhouse.io/embed", board: null },
  { url: "https://example.com/careers", board: null },
];

function runDetectChecks(): { pass: number; fail: number } {
  let pass = 0;
  let fail = 0;
  for (const c of DETECT_CASES) {
    const got = detectAts(c.url)?.boardUrl ?? null;
    if (got === c.board) {
      pass++;
      console.log(`  PASS  ${c.url} → ${got ?? "no provider"}`);
    } else {
      fail++;
      console.log(
        `  FAIL  ${c.url} → ${got ?? "no provider"}, expected ${c.board ?? "no provider"}`,
      );
    }
  }
  return { pass, fail };
}

// A link to one posting, as a web search returns it, resolves to its board and
// the board's own id for it. Every link in a group is the same posting — a
// search hit with tracking params, another case or locale, and the `sourceUrl`
// that board's reader stores for it — so they must agree on board and id, or a
// role is saved twice and a hit never finds its posting on the board. `null` =
// not one posting on a board we can address postings on.
const POSTING_CASES: Array<{
  urls: string[];
  posting: { board: string; id: string } | null;
}> = [
  {
    urls: [
      "https://boards.greenhouse.io/atbayjobs/jobs/5718989003?utm_source=x&gh_src=y",
      "https://job-boards.greenhouse.io/atbayjobs/jobs/5718989003",
      "https://boards.greenhouse.io/embed/job_app?for=atbayjobs&token=5718989003&b=https%3A%2F%2Fexample.com",
    ],
    posting: {
      board: "https://boards.greenhouse.io/atbayjobs",
      id: "5718989003",
    },
  },
  {
    // A custom-domain board's own `absolute_url` names the job by `gh_jid`.
    urls: ["https://stripe.com/jobs/search?gh_jid=7123456"],
    posting: null,
  },
  {
    urls: [
      "https://jobs.lever.co/uvcyber/26da3562-f84c-4f5c-b20c-7cd2f0f88b30",
      "https://jobs.lever.co/uvcyber/26DA3562-F84C-4F5C-B20C-7CD2F0F88B30/apply?lever-source=x",
    ],
    posting: {
      board: "https://jobs.lever.co/uvcyber",
      id: "26da3562-f84c-4f5c-b20c-7cd2f0f88b30",
    },
  },
  {
    urls: [
      "https://jobs.ashbyhq.com/tenex/2d78eb5a-c35a-4c98-a9e8-cb87556300e2?utm_id=1&utm_source=x",
      "https://jobs.ashbyhq.com/tenex/2d78eb5a-c35a-4c98-a9e8-cb87556300e2/application",
    ],
    posting: {
      board: "https://jobs.ashbyhq.com/tenex",
      id: "2d78eb5a-c35a-4c98-a9e8-cb87556300e2",
    },
  },
  {
    urls: [
      "https://apply.workable.com/huzzle/j/CD16BBB82C/?utm_source=x",
      "https://apply.workable.com/huzzle/j/cd16bbb82c",
    ],
    posting: { board: "https://apply.workable.com/huzzle", id: "cd16bbb82c" },
  },
  {
    // The reader's own link carries no account, so it names no board.
    urls: ["https://apply.workable.com/j/CD16BBB82C"],
    posting: null,
  },
  {
    urls: [
      "https://jobs.smartrecruiters.com/Visa/744000112507382?gh_src=x",
      "https://jobs.smartrecruiters.com/Visa/744000112507382-senior-analyst",
    ],
    posting: {
      board: "https://jobs.smartrecruiters.com/Visa",
      id: "744000112507382",
    },
  },
  {
    urls: [
      "https://crowdstrike.wd5.myworkdayjobs.com/en-US/crowdstrikecareers/job/USA---Remote/Active-Defense-Services-Analyst--Remote-_R30800?locationCountry=x&utm_source=y",
      "https://crowdstrike.wd5.myworkdayjobs.com/crowdstrikecareers/job/usa---remote/active-defense-services-analyst--remote-_r30800",
    ],
    posting: {
      board: "https://crowdstrike.wd5.myworkdayjobs.com/crowdstrikecareers",
      id: "active-defense-services-analyst--remote-_r30800",
    },
  },
  // A board, not a posting.
  { urls: ["https://boards.greenhouse.io/atbayjobs"], posting: null },
  { urls: ["https://jobs.lever.co/uvcyber"], posting: null },
  { urls: ["https://mmc.wd1.myworkdayjobs.com/en-US/MMC"], posting: null },
  // Aggregators are never a posting we can read.
  { urls: ["https://www.linkedin.com/jobs/view/4503266392"], posting: null },
];

// A reader's `sourceUrl` that names no board still has to give the id a search
// hit for the same posting gives, or the hit never finds it on the board.
const READER_ID_CASES: Array<{
  provider: { postingId?: (url: string) => string | null };
  sourceUrl: string;
  id: string;
}> = [
  {
    provider: greenhouse,
    sourceUrl: "https://stripe.com/jobs/search?gh_jid=7123456",
    id: "7123456",
  },
  {
    provider: workable,
    sourceUrl: "https://apply.workable.com/j/CD16BBB82C",
    id: "cd16bbb82c",
  },
];

function runPostingChecks(): { pass: number; fail: number } {
  let pass = 0;
  let fail = 0;
  for (const c of READER_ID_CASES) {
    const got = c.provider.postingId?.(c.sourceUrl) ?? null;
    if (got === c.id) {
      pass++;
      console.log(`  PASS  ${c.sourceUrl} → #${got}`);
    } else {
      fail++;
      console.log(`  FAIL  ${c.sourceUrl} → #${got}, expected #${c.id}`);
    }
  }
  for (const c of POSTING_CASES) {
    for (const url of c.urls) {
      const ref = resolvePostingUrl(url);
      const got = ref ? { board: ref.boardUrl, id: ref.postingId } : null;
      // Workday spells one board's site in either case; the reader groups
      // case-insensitively, so the check does too.
      const same =
        got === null || c.posting === null
          ? got === c.posting
          : got.board.toLowerCase() === c.posting.board.toLowerCase() &&
            got.id === c.posting.id;
      const show = (p: typeof got) => (p ? `${p.board} #${p.id}` : "none");
      if (same) {
        pass++;
        console.log(`  PASS  ${url} → ${show(got)}`);
      } else {
        fail++;
        console.log(
          `  FAIL  ${url} → ${show(got)}, expected ${show(c.posting)}`,
        );
      }
    }
  }
  return { pass, fail };
}

// A careers page names its board in an anchor, an embed script or a JSON blob,
// escaped three different ways. The vendor's marketing link and a single-tenant
// site (one board for everyone, so it identifies no one) must not come back.
const EMBED_FIXTURE = `
  <a href="https://boards.greenhouse.io/acme/jobs/1">Engineer</a>
  <a href="https://boards.greenhouse.io/acme/jobs/2">Designer</a>
  <script src="//boards.greenhouse.io/embed/job_board/js?for=acme"></script>
  <script>
    var a = {"url":"https:\\/\\/jobs.lever.co\\/other\\/abc"};
    var b = "https:\\u002F\\u002Fsnapchat.wd1.myworkdayjobs.com\\u002Fsnap";
  </script>
  <a href="https://www.amazon.jobs/en/">Amazon</a>
  <a href="https://www.greenhouse.io/">Powered by Greenhouse</a>`;

function runEmbedChecks(): { pass: number; fail: number } {
  let pass = 0;
  let fail = 0;
  const check = (name: string, ok: boolean, detail: string) => {
    if (ok) {
      pass++;
      console.log(`  PASS  ${name}`);
    } else {
      fail++;
      console.log(`  FAIL  ${name} — ${detail}`);
    }
  };
  const found = findEmbeddedBoards(EMBED_FIXTURE);
  const seen = found.map((b) => `${b.boardUrl} ×${b.links}`).join(", ");
  check(
    "most-linked board first, counting the embed script",
    found[0]?.boardUrl === "https://boards.greenhouse.io/acme" &&
      found[0]?.links === 3,
    seen,
  );
  check(
    "reads a JSON-escaped and a unicode-escaped URL",
    found.some((b) => b.boardUrl === "https://jobs.lever.co/other") &&
      found.some(
        (b) => b.boardUrl === "https://snapchat.wd1.myworkdayjobs.com/snap",
      ),
    seen,
  );
  check("nothing but those three boards", found.length === 3, seen);
  return { pass, fail };
}

function runExtractionChecks(): { pass: number; fail: number } {
  let pass = 0;
  let fail = 0;
  const check = (name: string, ok: boolean, detail: string) => {
    if (ok) {
      pass++;
      console.log(`  PASS  ${name}`);
    } else {
      fail++;
      console.log(`  FAIL  ${name} — ${detail}`);
    }
  };

  const feedItems = parseFeedItems(RSS_FIXTURE);
  check(
    "RSS feed parses to 3 items",
    feedItems?.length === 3,
    `got ${feedItems?.length ?? "null"}`,
  );
  const feedMatch = feedItems ? looksLikeJobArray(feedItems) : null;
  check(
    "RSS items read as a job array via <link>",
    feedMatch?.keys.identity === "link",
    `identity=${feedMatch?.keys.identity ?? "none"}`,
  );

  const harvested = harvestBlobs(NEXT_DATA_FIXTURE);
  check(
    "harvests both __NEXT_DATA__ and the __NUXT__ assignment",
    harvested.some((b) => b.spec.kind === "script-id") &&
      harvested.some((b) => b.spec.kind === "assignment"),
    harvested.map((b) => b.label).join(", ") || "nothing",
  );
  const fromBlob = harvested
    .map((b) => findJobArray(b.value))
    .find((m) => m != null);
  check(
    "finds the postings inside a harvested blob",
    fromBlob != null,
    "no job array found",
  );

  return { pass, fail };
}

function main(): void {
  let pass = 0;
  let fail = 0;

  console.log("\njob-shape detection\n");
  for (const c of CASES) {
    const match =
      c.search === "blob" ? findJobArray(c.value) : looksLikeJobArray(c.value);
    const accepted = match != null;
    const wanted = c.expect === "accept";

    if (accepted !== wanted) {
      fail++;
      console.log(
        `  FAIL  ${c.name} — expected ${c.expect}, got ${accepted ? "accept" : "reject"}`,
      );
      continue;
    }

    const problems: string[] = [];
    if (match) {
      if (c.path != null && match.path !== c.path) {
        problems.push(`path ${match.path} != ${c.path}`);
      }
      for (const [key, want] of Object.entries(c.keys ?? {})) {
        const got = match.keys[key as keyof JobKeyMapping];
        if (got !== want)
          problems.push(`${key} ${String(got)} != ${String(want)}`);
      }
    }
    if (problems.length > 0) {
      fail++;
      console.log(`  FAIL  ${c.name} — ${problems.join("; ")}`);
    } else {
      pass++;
      console.log(`  PASS  ${c.name}`);
    }
  }

  console.log("\nextraction\n");
  const extraction = runExtractionChecks();
  pass += extraction.pass;
  fail += extraction.fail;

  console.log("\nsitemap path scope\n");
  const scope = runScopeChecks();
  pass += scope.pass;
  fail += scope.fail;

  console.log("\nboard identity (aggregator guard)\n");
  const identity = runIdentityChecks();
  pass += identity.pass;
  fail += identity.fail;

  console.log("\nown host\n");
  const ownHost = runOwnHostChecks();
  pass += ownHost.pass;
  fail += ownHost.fail;

  console.log("\nboard names the company (advice to the hunter)\n");
  const boardName = runBoardNameChecks();
  pass += boardName.pass;
  fail += boardName.fail;

  console.log("\nreader link follows the board\n");
  const readerLink = runReaderLinkChecks();
  pass += readerLink.pass;
  fail += readerLink.fail;

  console.log("\nposting ownership (recipe validation)\n");
  const validation = runValidationChecks();
  pass += validation.pass;
  fail += validation.fail;

  console.log("\nposting bodies (recipe validation)\n");
  const body = runBodyChecks();
  pass += body.pass;
  fail += body.fail;

  console.log("\nblob outline\n");
  const outline = runOutlineChecks();
  pass += outline.pass;
  fail += outline.fail;

  console.log("\nrow selectors\n");
  const selectors = runSelectorChecks();
  pass += selectors.pass;
  fail += selectors.fail;

  console.log("\nboard detection\n");
  const detect = runDetectChecks();
  pass += detect.pass;
  fail += detect.fail;

  console.log("\npostings a link points at\n");
  const postings = runPostingChecks();
  pass += postings.pass;
  fail += postings.fail;

  console.log("\nboards named on a careers page\n");
  const embed = runEmbedChecks();
  pass += embed.pass;
  fail += embed.fail;

  console.log(`\n${pass} passed, ${fail} failed\n`);
  if (fail > 0) process.exit(1);
}

main();
