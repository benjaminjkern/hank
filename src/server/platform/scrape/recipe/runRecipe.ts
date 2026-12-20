// Execute one BoardRecipe. This is the only thing that runs a recipe, and that
// is the whole safety argument: the invariants every provider file has to
// remember live here once, and a recipe has no way to omit them.
//
// What the runner owns and a recipe cannot touch:
//   - `assertPublicUrl` + the ambient abort/timeout, both free via `fetchText`
//   - the job caps and the `truncatedAt` accounting
//   - `attributes: rawAttrs(item)`
//   - detail concurrency
//   - the post-run validation gate
//
// NEVER build an AbortController in here. The abort signal is ambient
// (scrapeSignal.ts) precisely because it has to reach fetches several frames
// below the entry point; a local controller silently ignores the user's Stop.
// `fetchText` already asks for the right signal.

import { isRecord } from "@/shared/utils/guards";
import { htmlToText } from "@/shared/utils/html";
import { titleCaseSlug, truncate } from "@/shared/utils/text";
import { urlHost } from "@/shared/utils/url";

import { fetchText, rawAttrs } from "../ats/shared";
import { extractBlob, harvestBlobs } from "../generic/blobs";
import { parseFeedItems } from "../generic/feed";
import { outlineOf } from "../generic/outline";
import { sitemapLocs } from "../generic/sitemap";

import { findElements, readField, readPath } from "./fields";
import {
  duplicateUrlsError,
  recipeStructureErrors,
  validateRecipeRun,
} from "./validate";

import type { BoardRecipe, DetailStrategy, ListSource, Paging } from "./types";
import type { FetchFailure } from "../ats/shared";
import type { ScrapeFailureKind, ScrapedCompany, ScrapedJob } from "../types";

// Sized against runScrapeJobsForCompany's 90s budget, same reasoning as the
// wired providers. A recipe with a detail strategy pays a full page fetch per
// posting rather than a JSON row, so its ceiling is far lower — a board past it
// reports truncatedAt and simply never auto-closes anything, which is the
// correct trade for a learned source anyway.
const LIST_CAP = 300;
const DETAIL_CAP = 60;
const DETAIL_CONCURRENCY = 5;
const MAX_PAGES = 20;

// `sample` answers "does this plan locate postings?" rather than "what is on
// this board?" — it caps the detail fan-out hard. A verification call inside a
// recon loop asks the first question up to eight times, and answering it with a
// full 60-page crawl each time is what made recon take minutes per company.
const SAMPLE_DETAIL_CAP = 6;

export type RecipeRunOpts = {
  boardUrl?: string;
  sample?: boolean;
  // Whose board this is, when the caller knows. Only the gate reads it — see
  // validate.ts for what it lets through.
  companyName?: string;
};

// How far a run got. Whoever is authoring the recipe needs it to know WHAT to
// change — the list source, one field spec, or nothing at all — and `error`
// can't carry that without someone pattern-matching prose.
export type RecipeFailureStage =
  // The recipe object itself can't be run.
  | "malformed"
  // The board didn't answer.
  | "fetch"
  // The page came back and the list source found no rows in it.
  | "locate"
  // Rows were found and none of them became a posting.
  | "fields"
  // Postings were built and the gate rejected the run.
  | "validation";

export type RecipeRunResult =
  | { ok: true; data: ScrapedCompany }
  | {
      ok: false;
      error: string;
      stage: RecipeFailureStage;
      // Only ever "transient", and only for a board that couldn't be reached:
      // whether a broken plan is worth re-authoring is the caller's call.
      kind?: Extract<ScrapeFailureKind, "transient">;
      // What the recipe's author needs to fix it: row counts, the spec that
      // found nothing, and the shape of what it was pointed at. Apart from
      // `error` because `error` is stored and read by an operator, and this
      // runs to a screenful.
      detail?: string;
    };

export async function runBoardRecipe(
  recipe: BoardRecipe,
  opts: RecipeRunOpts = {},
): Promise<RecipeRunResult> {
  const structural = recipeStructureErrors(recipe);
  if (structural.length > 0) {
    return {
      ok: false,
      stage: "malformed",
      error: `recipe malformed: ${structural.join("; ")}`,
    };
  }

  const boardUrl = opts.boardUrl ?? recipe.list.url;
  const list = await fetchListItems(recipe, boardUrl);
  if (!list.ok) {
    return {
      ok: false,
      stage: list.stage,
      error: list.error,
      ...(list.transient ? { kind: "transient" as const } : {}),
      ...(list.detail ? { detail: list.detail } : {}),
    };
  }

  const items = distinctItems(list.items);
  const board: BoardAddresses = [boardUrl, recipe.list.url];

  // sourceUrl is read off the list row, so the whole list is held to "one
  // posting, one address" before any posting page is fetched. The gate below
  // sees only the rows under the detail cap — left to it, a sampled run passes
  // a plan the scrape then rejects.
  if (recipe.detail) {
    const clash = listUrlClash(items, recipe, boardUrl);
    if (clash) {
      return {
        ok: false,
        stage: "validation",
        error: `recipe produced unusable postings: ${duplicateUrlsError(clash.duplicates)}`,
        detail: describeClash(items.length, clash),
      };
    }
  }

  const cap = recipe.detail
    ? opts.sample
      ? SAMPLE_DETAIL_CAP
      : DETAIL_CAP
    : LIST_CAP;
  const capped = items.slice(0, cap);

  const rows = recipe.detail
    ? await mapWithDetail(capped, recipe, recipe.detail, boardUrl, board)
    : capped.map((item) => toRow(item, recipe, boardUrl));

  const kept = rows.flatMap((row) => ("job" in row ? [row.job] : []));
  if (kept.length === 0) return noPostingBuilt(rows, recipe);

  const validation = validateRecipeRun(
    kept,
    recipe,
    boardUrl,
    opts.companyName,
  );
  if (!validation.ok) {
    return {
      ok: false,
      stage: "validation",
      error: `recipe produced unusable postings: ${validation.errors.join("; ")}`,
      detail: describeRows(rows, recipe),
    };
  }

  if (!recipe.detail && "template" in recipe.fields.sourceUrl) {
    const deadEnd = await builtUrlDeadEnd(validation.jobs, board);
    if (deadEnd) {
      return {
        ok: false,
        stage: "validation",
        error: `recipe produced unusable postings: the sourceUrl template builds addresses that aren't postings (${deadEnd})`,
        detail: [
          `fields.sourceUrl ${JSON.stringify(recipe.fields.sourceUrl)} is a guess until a built URL loads as a posting. Read the row for the link the board itself publishes, or build the template from different keys.`,
          "One row, as the field specs see it:",
          sketchItem(capped[0]),
        ].join("\n"),
      };
    }
  }

  // `truncatedAt` is a claim about COMPLETENESS and must be computed against
  // what actually came back, never against the cap constant — a dropped detail
  // fetch on a sub-cap board is missing from the list exactly like a capped
  // posting, and both make the board look smaller than it is.
  const boardTotal = list.declaredTotal ?? items.length;
  const truncated = boardTotal > validation.jobs.length || list.moreAvailable;

  return {
    ok: true,
    data: {
      companyName: companyNameFor(recipe, capped, boardUrl),
      jobs: validation.jobs,
      diagnostics: {
        provider: "recipe",
        fetchedUrl: boardUrl,
        pageLength: list.bytes,
        pageSnippet: list.snippet,
        ...(truncated ? { truncatedAt: validation.jobs.length } : {}),
      },
    },
  };
}

// -- the list half -----------------------------------------------------------

type ListResult =
  | {
      ok: true;
      // A JSON object per posting, or the row's HTML for an `html` source.
      items: RecipeItem[];
      declaredTotal: number | null;
      moreAvailable: boolean;
      bytes: number;
      snippet: string;
    }
  | ListFailure;

type ListFailure = {
  ok: false;
  stage: "fetch" | "locate";
  error: string;
  transient?: boolean;
  detail?: string;
};

// An `html` row has no object to path into, so it carries its markup instead.
// Everything downstream branches on `htmlRow` being present.
type RecipeItem = { value: unknown; htmlRow?: string };

async function fetchListItems(
  recipe: BoardRecipe,
  boardUrl: string,
): Promise<ListResult> {
  const items: RecipeItem[] = [];
  let bytes = 0;
  let snippet = "";
  let declaredTotal: number | null = null;
  let moreAvailable = false;

  const maxPages = recipe.paging ? pageLimit(recipe.paging) : 1;
  let cursor: string | null = null;
  let firstPage: unknown = null;

  for (let page = 0; page < maxPages; page++) {
    const url = pagedUrl(recipe, page, cursor);
    const fetched = await fetchListPage(recipe.list, url);
    if (!fetched.ok) {
      // A first-page failure is the whole board; a later one just ends paging
      // with what we have, and the truncation bit records the shortfall.
      if (page === 0) return fetched;
      moreAvailable = true;
      break;
    }
    bytes += fetched.bytes;
    if (!snippet) snippet = fetched.snippet;
    if (page === 0) firstPage = fetched.value;

    const pageItems = itemsFromPage(fetched.value, recipe);
    if (recipe.paging?.kind === "total-count") {
      const t = readPath(fetched.value, recipe.paging.totalPath);
      if (typeof t === "number") declaredTotal = t;
    }
    if (recipe.paging?.kind === "cursor") {
      const c = readPath(fetched.value, recipe.paging.cursorPath);
      cursor = typeof c === "string" && c !== "" ? c : null;
    }
    items.push(...pageItems);

    if (pageItems.length === 0) break;
    if (!recipe.paging) break;
    if (recipe.paging.kind === "cursor" && cursor == null) break;
    if (items.length >= LIST_CAP) {
      moreAvailable = true;
      break;
    }
  }

  if (items.length === 0) {
    return {
      ok: false,
      stage: "locate",
      error: `no postings at ${boardUrl} (${listLocator(recipe)})`,
      detail: describeEmptyList(recipe, firstPage),
    };
  }
  return { ok: true, items, declaredTotal, moreAvailable, bytes, snippet };
}

// A board that draws one card twice — a featured strip above the full list —
// has published one posting. Only a row identical to an earlier one collapses:
// different rows that share a URL are still the locator bug the gate reports.
function distinctItems(items: RecipeItem[]): RecipeItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = item.htmlRow ?? JSON.stringify(item.value);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

type UrlClash = {
  duplicates: number;
  url: string;
  rows: [RecipeItem, RecipeItem];
};

function listUrlClash(
  items: RecipeItem[],
  recipe: BoardRecipe,
  boardUrl: string,
): UrlClash | null {
  const firstWith = new Map<string, RecipeItem>();
  let duplicates = 0;
  let shown: Pick<UrlClash, "url" | "rows"> | null = null;
  for (const item of items) {
    const url = readField(
      recipe.fields.sourceUrl,
      item.value,
      boardUrl,
      item.htmlRow,
    );
    if (!url) continue;
    const earlier = firstWith.get(url);
    if (!earlier) {
      firstWith.set(url, item);
      continue;
    }
    duplicates++;
    shown ??= { url, rows: [earlier, item] };
  }
  return shown ? { duplicates, ...shown } : null;
}

function describeClash(located: number, clash: UrlClash): string {
  return [
    `${located} rows located; ${clash.duplicates} of them resolve to a URL an earlier, different row already has — for one, ${clash.url}.`,
    "Two rows that share it, as the field specs see them:",
    sketchItem(clash.rows[0]),
    "---",
    sketchItem(clash.rows[1]),
  ].join("\n");
}

// The part of the recipe that picks rows out of the page, named the way the
// recipe spells it.
function listLocator(recipe: BoardRecipe): string {
  switch (recipe.list.kind) {
    case "html":
      return `rowSelector "${recipe.list.rowSelector}"`;
    case "sitemap":
      return `sitemap URLs containing "${recipe.list.pathContains}"`;
    case "feed":
      return "feed items";
    default:
      return `itemsPath "${recipe.itemsPath}"`;
  }
}

const MAX_SKETCH_CHARS = 1_500;
const MAX_ROW_HTML_CHARS = 700;

// The page answered and the list source found nothing in it. Show what IS
// there, because the fix is always a different locator into this same page.
function describeEmptyList(recipe: BoardRecipe, firstPage: unknown): string {
  const list = recipe.list;
  if (list.kind === "html") {
    const html = typeof firstPage === "string" ? firstPage : "";
    const links = html.match(/<a\s/gi)?.length ?? 0;
    return `rowSelector "${list.rowSelector}" matched 0 elements. The page is ${html.length} chars of HTML with ${links} links in it — if the roles aren't among them, the page renders them with JavaScript and the list source has to be an endpoint or an embedded blob instead.`;
  }
  if (list.kind === "feed") {
    return "The response has no RSS <item> or Atom <entry> elements.";
  }
  if (list.kind === "sitemap") {
    const locs = sitemapLocs(typeof firstPage === "string" ? firstPage : "");
    const containing = locs.filter((loc) => loc.includes(list.pathContains));
    const sample = (containing.length > 0 ? containing : locs).slice(0, 5);
    return [
      `${locs.length} URLs in the sitemap; ${containing.length} contain "${list.pathContains}"${list.pathPrefix ? `; ${containing.filter((loc) => inPrefix(loc, list.pathPrefix)).length} of those are under pathPrefix "${list.pathPrefix}"` : ""}.`,
      ...(sample.length > 0 ? ["A few of them:", ...sample] : []),
    ].join("\n");
  }
  const found = readPath(firstPage, recipe.itemsPath);
  const whatIsThere =
    found === undefined
      ? "nothing"
      : Array.isArray(found)
        ? "an empty array"
        : `a ${found === null ? "null" : typeof found}, not an array`;
  return [
    `itemsPath "${recipe.itemsPath}" points at ${whatIsThere}. The payload:`,
    truncate(outlineOf(firstPage), MAX_SKETCH_CHARS),
  ].join("\n");
}

function pageLimit(paging: Paging): number {
  const declared =
    paging.kind === "total-count"
      ? Math.ceil(LIST_CAP / Math.max(1, paging.size))
      : paging.maxPages;
  return Math.min(Math.max(1, declared), MAX_PAGES);
}

function pagedUrl(
  recipe: BoardRecipe,
  page: number,
  cursor: string | null,
): string {
  const base = recipe.list.url;
  const paging = recipe.paging;
  if (!paging) return base;
  // Page 0 is the recipe's URL as written — the first request must be the one
  // the recipe was authored and verified against, not a synthesized `?page=1`.
  if (page === 0) return base;
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    return base;
  }
  switch (paging.kind) {
    case "page-param":
      u.searchParams.set(paging.param, String(paging.start + page));
      break;
    case "offset-param":
      u.searchParams.set(paging.param, String(page * paging.size));
      break;
    case "total-count":
      u.searchParams.set(paging.param, String(page * paging.size));
      break;
    case "cursor":
      if (cursor != null) u.searchParams.set(paging.param, cursor);
      break;
  }
  return u.toString();
}

type FetchedPage =
  { ok: true; value: unknown; bytes: number; snippet: string } | ListFailure;

async function fetchListPage(
  list: ListSource,
  url: string,
): Promise<FetchedPage> {
  switch (list.kind) {
    case "json": {
      const res = await fetchText(url, {
        method: list.method ?? "GET",
        headers: { Accept: "application/json", ...(list.headers ?? {}) },
        ...(list.body != null ? { body: list.body } : {}),
      });
      if (!res.ok) return unreachable(res);
      let value: unknown;
      try {
        value = JSON.parse(res.text);
      } catch {
        return {
          ok: false,
          stage: "locate",
          error: `${url}: not JSON`,
          detail: `The response starts: ${truncate(res.text.trim(), 300)}`,
        };
      }
      return {
        ok: true,
        value,
        bytes: res.text.length,
        snippet: res.text.slice(0, 400),
      };
    }
    case "embedded": {
      const res = await fetchText(url, { headers: htmlHeaders() });
      if (!res.ok) return unreachable(res);
      const value = extractBlob(res.text, list.blob);
      if (value == null) {
        const present = harvestBlobs(res.text).map((blob) => blob.label);
        return {
          ok: false,
          stage: "locate",
          error: `${url}: no ${list.blob.kind} blob found`,
          detail:
            present.length > 0
              ? `Blobs that ARE on the page: ${present.join(", ")}.`
              : "The page carries no JSON blob at all.",
        };
      }
      return {
        ok: true,
        value,
        bytes: res.text.length,
        snippet: res.text.slice(0, 400),
      };
    }
    case "html":
    case "feed":
    case "sitemap": {
      const res = await fetchText(url, { headers: htmlHeaders() });
      if (!res.ok) return unreachable(res);
      return {
        ok: true,
        value: res.text,
        bytes: res.text.length,
        snippet: res.text.slice(0, 400),
      };
    }
  }
}

function unreachable(failure: FetchFailure): ListFailure {
  return {
    ok: false,
    stage: "fetch",
    error: failure.error,
    transient: failure.transient,
  };
}

// Branded careers wrappers reject obvious bot UAs with a 403/406, and we're
// only reading public markup, so present as a browser for the HTML fetches.
export function htmlHeaders(): Record<string, string> {
  return {
    "User-Agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  };
}

function itemsFromPage(value: unknown, recipe: BoardRecipe): RecipeItem[] {
  if (recipe.list.kind === "html") {
    const html = typeof value === "string" ? value : "";
    return findElements(html, recipe.list.rowSelector, LIST_CAP).map((el) => ({
      value: {},
      htmlRow: el.outer,
    }));
  }
  if (recipe.list.kind === "feed") {
    const parsed = parseFeedItems(typeof value === "string" ? value : "");
    return (parsed ?? []).slice(0, LIST_CAP).map((v) => ({ value: v }));
  }
  if (recipe.list.kind === "sitemap") {
    const xml = typeof value === "string" ? value : "";
    const { pathContains, pathPrefix } = recipe.list;
    return sitemapLocs(xml)
      .filter((loc) => loc.includes(pathContains) && inPrefix(loc, pathPrefix))
      .slice(0, LIST_CAP)
      .map((loc) => ({ value: { url: loc } }));
  }
  const found = readPath(value, recipe.itemsPath);
  if (!Array.isArray(found)) return [];
  return found.map((v) => ({ value: v }));
}

function inPrefix(loc: string, pathPrefix: string | undefined): boolean {
  if (!pathPrefix || pathPrefix === "/") return true;
  try {
    return new URL(loc).pathname.startsWith(pathPrefix);
  } catch {
    return false;
  }
}

// -- item → job --------------------------------------------------------------

// Why a located row didn't become a posting. Each names the one part of the
// recipe that has to change.
type RowMiss =
  | "sourceUrl"
  | "title"
  | "detailUrl"
  | "detailFetch"
  | "detailRedirect"
  | "detailExtract";

type Row =
  | { item: RecipeItem; job: ScrapedJob }
  | { item: RecipeItem; miss: RowMiss; note?: string; transient?: boolean };

function toRow(item: RecipeItem, recipe: BoardRecipe, boardUrl: string): Row {
  const read = (key: keyof BoardRecipe["fields"]) =>
    readField(recipe.fields[key], item.value, boardUrl, item.htmlRow);

  const sourceUrl = read("sourceUrl");
  if (!sourceUrl) return { item, miss: "sourceUrl" };
  const title = read("title");
  if (!title) return { item, miss: "title" };

  const location = read("location");
  const department = read("department");
  const compensation = read("compensation");
  const employmentType = read("employmentType");
  const body = read("rawContent");

  return {
    item,
    job: {
      title,
      sourceUrl,
      rawContent:
        body ??
        (recipe.listOnly
          ? listOnlyBody(title, {
              location,
              department,
              compensation,
              employmentType,
            })
          : ""),
      ...(location ? { location } : {}),
      ...(department ? { department } : {}),
      ...(compensation ? { compensation } : {}),
      ...(employmentType ? { employmentType } : {}),
      // Same uncurated dump the wired providers do: whatever the board
      // published for this posting, minus description blobs, so a field nobody
      // mapped isn't lost. HTML rows have no object to dump.
      ...(isRecord(item.value) ? { attributes: rawAttrs(item.value) } : {}),
    },
  };
}

// A board that publishes no body still owes the scan pass something to read.
// Only reachable when the recipe declares listOnly — otherwise a missing body
// is a recipe bug and validate.ts must see it as one.
function listOnlyBody(
  title: string,
  attrs: Record<string, string | null>,
): string {
  const meta = Object.values(attrs).filter(Boolean).join(" · ");
  return meta ? `${title}\n${meta}` : title;
}

// -- the detail half ---------------------------------------------------------

async function mapWithDetail(
  items: RecipeItem[],
  recipe: BoardRecipe,
  detail: DetailStrategy,
  boardUrl: string,
  board: BoardAddresses,
): Promise<Row[]> {
  const out: Row[] = [];
  for (let i = 0; i < items.length; i += DETAIL_CONCURRENCY) {
    const chunk = items.slice(i, i + DETAIL_CONCURRENCY);
    const settled = await Promise.allSettled(
      chunk.map((item) => withDetail(item, recipe, detail, boardUrl, board)),
    );
    settled.forEach((result, at) => {
      out.push(
        result.status === "fulfilled"
          ? result.value
          : {
              item: chunk[at],
              miss: "detailExtract",
              note: String(result.reason),
            },
      );
    });
  }
  return out;
}

async function withDetail(
  item: RecipeItem,
  recipe: BoardRecipe,
  detail: DetailStrategy,
  boardUrl: string,
  board: BoardAddresses,
): Promise<Row> {
  // sourceUrl is read pre-merge on purpose: it's what the detail fetch targets,
  // so it can't come from the detail response.
  const sourceUrl = readField(
    recipe.fields.sourceUrl,
    item.value,
    boardUrl,
    item.htmlRow,
  );
  if (!sourceUrl) return { item, miss: "sourceUrl" };

  const target = detail.urlTemplate
    ? readField(
        { template: detail.urlTemplate },
        item.value,
        boardUrl,
        item.htmlRow,
      )
    : sourceUrl;
  if (!target) return { item, miss: "detailUrl" };

  // A dropped detail fetch drops the posting rather than emitting a bodyless
  // one — the shortfall then shows up as truncation, which is what stops a
  // partial read from looking like a smaller board.
  const fetched = await fetchDetailValue(target, detail, board);
  if (!fetched.ok) return { item, ...fetched };

  const merged = isRecord(item.value)
    ? { ...item.value, detail: fetched.value }
    : { detail: fetched.value };
  return toRow({ value: merged, htmlRow: item.htmlRow }, recipe, boardUrl);
}

type DetailValue =
  | { ok: true; value: unknown }
  | {
      ok: false;
      miss: "detailFetch" | "detailRedirect" | "detailExtract";
      note: string;
      transient?: boolean;
    };

async function fetchDetailValue(
  url: string,
  detail: DetailStrategy,
  board: BoardAddresses,
): Promise<DetailValue> {
  const wantsJson = detail.extract.kind === "json";
  const res = await fetchText(url, {
    headers: wantsJson ? { Accept: "application/json" } : htmlHeaders(),
  });
  if (!res.ok) {
    return {
      ok: false,
      miss: "detailFetch",
      note: res.error,
      transient: res.transient,
    };
  }
  // Reading on would file the board's own page as this posting's body.
  if (ledBackToBoard(url, res.finalUrl, board)) {
    return {
      ok: false,
      miss: "detailRedirect",
      note: `${url} → ${res.finalUrl}`,
    };
  }

  const value = extractDetail(res.text, detail);
  return value == null
    ? {
        ok: false,
        miss: "detailExtract",
        note: `${url} answered with ${res.text.length} chars`,
      }
    : { ok: true, value };
}

function extractDetail(text: string, detail: DetailStrategy): unknown {
  switch (detail.extract.kind) {
    case "json": {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return null;
      }
      return detail.extract.path
        ? readPath(parsed, detail.extract.path)
        : parsed;
    }
    case "text":
      return htmlToText(text);
    case "page":
      return pageTitleAndText(text);
    case "selector": {
      const el = findElements(text, detail.extract.selector, 1)[0];
      return el ? htmlToText(el.inner) : null;
    }
    default:
      return extractBlob(text, detail.extract);
  }
}

// -- what went wrong, for whoever is writing the recipe -----------------------

function noPostingBuilt(rows: Row[], recipe: BoardRecipe): RecipeRunResult {
  const misses = rows.flatMap((row) => ("miss" in row ? [row] : []));
  // Every posting's own page failed to answer: that is the board being
  // unreachable, not the plan being wrong.
  if (misses.every((row) => row.miss === "detailFetch")) {
    return {
      ok: false,
      stage: "fetch",
      error: `every posting page failed to load (${misses[0]?.note ?? "no rows"})`,
      ...(misses.every((row) => row.transient)
        ? { kind: "transient" as const }
        : {}),
    };
  }
  return {
    ok: false,
    stage: "fields",
    error: `recipe located ${rows.length} row${rows.length === 1 ? "" : "s"} and none became a posting (${missCounts(rows)})`,
    detail: describeRows(rows, recipe),
  };
}

const MISS_ORDER: RowMiss[] = [
  "sourceUrl",
  "detailUrl",
  "detailFetch",
  "detailRedirect",
  "detailExtract",
  "title",
];

const MISS_LABEL: Record<RowMiss, string> = {
  sourceUrl: "no sourceUrl",
  detailUrl: "no detail URL",
  detailFetch: "posting page didn't load",
  detailRedirect: "posting URL led back to the board",
  detailExtract: "nothing extracted from the posting page",
  title: "no title",
};

function missCounts(rows: Row[]): string {
  return MISS_ORDER.flatMap((miss) => {
    const n = rows.filter((row) => "miss" in row && row.miss === miss).length;
    return n > 0 ? [`${n}× ${MISS_LABEL[miss]}`] : [];
  }).join(", ");
}

function explainMiss(miss: RowMiss, recipe: BoardRecipe, note: string): string {
  const spec = (key: "sourceUrl" | "title") =>
    JSON.stringify(recipe.fields[key]);
  switch (miss) {
    case "sourceUrl":
      return `fields.sourceUrl ${spec("sourceUrl")} found nothing in the row. It is read from the LIST row, before any detail fetch.`;
    case "title":
      return `fields.title ${spec("title")} found nothing in the row${recipe.detail ? " — what the detail fetch returned sits under `detail`" : ""}.`;
    case "detailUrl":
      return `detail.urlTemplate "${recipe.detail?.urlTemplate ?? ""}" left a placeholder unfilled.`;
    case "detailFetch":
      return `the posting's own page didn't load (${note}).`;
    case "detailRedirect":
      return `the posting's URL redirected to the board itself (${note}), so it isn't a posting's address. Read the row for the link the board publishes instead of building one.`;
    case "detailExtract":
      return `detail.extract ${JSON.stringify(recipe.detail?.extract)} found nothing on the posting's page (${note}).`;
  }
}

// Counts, the spec behind each kind of miss, and one row drawn the way a field
// spec sees it — so the next attempt changes the one thing that was wrong
// instead of guessing at the whole recipe again.
function describeRows(rows: Row[], recipe: BoardRecipe): string {
  const built = rows.flatMap((row) => ("job" in row ? [row] : []));
  const lines = [
    `${rows.length} row${rows.length === 1 ? "" : "s"} located, ${built.length} became postings.`,
  ];
  for (const miss of MISS_ORDER) {
    const hits = rows.flatMap((row) =>
      "miss" in row && row.miss === miss ? [row] : [],
    );
    if (hits.length === 0) continue;
    lines.push(
      `- ${hits.length}× ${explainMiss(miss, recipe, hits[0].note ?? "")}`,
    );
  }
  const first = built[0];
  if (first) {
    lines.push(
      `First posting built: "${first.job.title}" → ${first.job.sourceUrl} (body ${first.job.rawContent.length} chars).`,
    );
  }
  const shown = rows.find((row) => "miss" in row) ?? rows[0];
  if (shown) {
    lines.push("One row, as the field specs see it:", sketchItem(shown.item));
  }
  return lines.join("\n");
}

function sketchItem(item: RecipeItem): string {
  const parts: string[] = [];
  if (item.htmlRow != null) {
    parts.push(truncate(item.htmlRow.trim(), MAX_ROW_HTML_CHARS));
  }
  if (isRecord(item.value) && Object.keys(item.value).length > 0) {
    parts.push(truncate(outlineOf(item.value), MAX_SKETCH_CHARS));
  }
  return parts.join("\n");
}

// -- does a posting URL lead to a posting? -----------------------------------

// The addresses the list was read from. A posting URL that lands on one of
// them was never a posting's address.
type BoardAddresses = string[];

// Host and path only: a redirect that lands on the board with a different
// query string has still landed on the board.
function pageAddress(url: string): string | null {
  try {
    const u = new URL(url);
    return `${u.host.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return null;
  }
}

// Only a URL that MOVED counts. A board that addresses its postings by query
// string (`/careers?job=123`) shares the board's path and is a real address.
function ledBackToBoard(
  requested: string,
  landed: string,
  board: BoardAddresses,
): boolean {
  const at = pageAddress(landed);
  if (at == null || at === pageAddress(requested)) return false;
  return board.some((url) => pageAddress(url) === at);
}

const BUILT_URL_CHECKS = 3;

// A URL the recipe BUILT is a guess until one loads. A detail step loads every
// one; without it nothing else ever does, so the first few are loaded here.
// Returns what was wrong with them, or null — a page that answers anything
// other than "gone" or "back to the board" (a bot wall, a timeout) proves
// nothing either way and is not held against the recipe.
async function builtUrlDeadEnd(
  jobs: ScrapedJob[],
  board: BoardAddresses,
): Promise<string | null> {
  const checked = await Promise.all(
    jobs.slice(0, BUILT_URL_CHECKS).map(async (job) => {
      const res = await fetchText(job.sourceUrl, { headers: htmlHeaders() });
      if (!res.ok) {
        return res.status === 404 || res.status === 410
          ? `${job.sourceUrl} answered ${res.status}`
          : "unknown";
      }
      return ledBackToBoard(job.sourceUrl, res.finalUrl, board)
        ? `${job.sourceUrl} redirected to ${res.finalUrl}`
        : "posting";
    }),
  );
  if (checked.includes("posting")) return null;
  return checked.find((result) => result !== "unknown") ?? null;
}

// The two things every posting page has, whatever built it. `<h1>` first
// because a `<title>` is usually suffixed with the company and the board name
// ("Senior Engineer | Careers | Acme"), which would land in Job.title verbatim;
// the suffix is trimmed off the fallback for the same reason.
function pageTitleAndText(
  html: string,
): { title: string; text: string } | null {
  const h1 = findElements(html, "h1", 1)[0];
  const fromH1 = h1 ? htmlToText(h1.inner).trim() : "";
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const fromTitle = titleTag
    ? htmlToText(titleTag[1])
        .split(/\s+[|–—-]\s+/)[0]
        .trim()
    : "";
  const title = fromH1 || fromTitle;
  const body = /<main[\s\S]*?<\/main>/i.exec(html)?.[0] ?? html;
  const text = htmlToText(body);
  return title ? { title, text } : null;
}

// -- misc --------------------------------------------------------------------

function companyNameFor(
  recipe: BoardRecipe,
  items: RecipeItem[],
  boardUrl: string,
): string {
  for (const item of items) {
    const name = readField(
      recipe.companyName,
      item.value,
      boardUrl,
      item.htmlRow,
    );
    if (name) return name;
  }
  // The caller already knows the company — this is only a label on the scrape
  // result, so the board's host is a fine fallback.
  const host = urlHost(boardUrl);
  return host
    ? titleCaseSlug(host.replace(/^www\./, "").split(".")[0])
    : "Unknown";
}
