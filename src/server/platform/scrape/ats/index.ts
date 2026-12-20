import type { ApplicationQuestionsEnvelope } from "@/shared/applicationQuestions";

import { amazon } from "./providers/amazon";
import { apple } from "./providers/apple";
import { ashby } from "./providers/ashby";
import { eightfold } from "./providers/eightfold";
import { gem } from "./providers/gem";
import { google } from "./providers/google";
import { greenhouse } from "./providers/greenhouse";
import { icims } from "./providers/icims";
import { jazzhr } from "./providers/jazzhr";
import { lever } from "./providers/lever";
import { meta } from "./providers/meta";
import { oracle } from "./providers/oracle";
import { rippling } from "./providers/rippling";
import { shopify } from "./providers/shopify";
import { smartrecruiters } from "./providers/smartrecruiters";
import { teamtailor } from "./providers/teamtailor";
import { workable } from "./providers/workable";
import { workday } from "./providers/workday";
import { boardFetchFailed, fetchText } from "./shared";

import type {
  AtsHandler,
  AtsProviderModule,
  FetchAllOpts,
  QuestionsHints,
} from "./shared";
import type { ScrapeResult } from "../types";

// Public re-exports: the scrape helpers used outside this module keep their
// existing "@/server/platform/scrape/ats" import path (this file resolves that specifier).
export { extractGreenhouseSlugFromBoardUrl } from "./providers/greenhouse";

// The provider registry. Detection walks it in order; hosts are distinct so
// order shouldn't matter, but don't rely on that. Add a new ATS = add a
// providers/{name}.ts and one entry here. See docs/ats-scrapers.md.
const REGISTRY: AtsProviderModule[] = [
  greenhouse,
  lever,
  ashby,
  workday,
  teamtailor,
  gem,
  amazon,
  smartrecruiters,
  workable,
  eightfold,
  rippling,
  oracle,
  apple,
  jazzhr,
  shopify,
  google,
  meta,
  icims,
];

// URL-regex-match a board URL to its provider's AtsHandler. Simple providers
// ship {jsonUrl, parse}; bespoke ones ship {fetchedUrl, fetchAll}. Null = not a
// recognized ATS URL.
export function detectAts(url: string): AtsHandler | null {
  for (const p of REGISTRY) {
    const handler = p.detect(url);
    if (handler) return handler;
  }
  return null;
}

// Every tenant board a page links to or embeds, as the canonical board URL and
// how many times the page pointed at it, most-linked first.
//
// A company's own careers page nearly always carries its board's address — a
// "View openings" button, an embed script, a link per posting — so this is how
// a board no one could guess (a Workday shard, an unpredictable slug) is found.
// It reads every URL-shaped literal rather than `href`s alone, because an embed
// names its board inside a script or a JSON blob as often as in an anchor.
//
// Whether a board found here is THIS company's is the caller's question: a
// portfolio page links to a dozen employers' boards, and a "powered by" badge
// links to the vendor's.
export function findEmbeddedBoards(
  html: string,
): Array<{ boardUrl: string; links: number }> {
  // JSON-escaped (`https:\/\/`, `\u002F`) and entity-escaped (`&amp;`) forms
  // are the same URL once the page is parsed.
  const text = html
    .replace(/\\u002f/gi, "/")
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&");
  const links = new Map<string, number>();
  // The scheme is optional because embed scripts are routinely written
  // protocol-relative (`//boards.greenhouse.io/embed/…`).
  for (const m of text.matchAll(/(https?:)?\/\/[^\s"'<>\\)]+/g)) {
    const boardUrl = tenantBoardUrl(m[1] ? m[0] : `https:${m[0]}`);
    if (boardUrl) links.set(boardUrl, (links.get(boardUrl) ?? 0) + 1);
  }
  return [...links.entries()]
    .map(([boardUrl, count]) => ({ boardUrl, links: count }))
    .sort((a, b) => b.links - a.links);
}

function tenantBoardUrl(url: string): string | null {
  for (const p of REGISTRY) {
    if (!p.tenantBoards) continue;
    const handler = p.detect(url);
    if (handler) return handler.boardUrl;
  }
  return null;
}

// Router: delegates to the right ATS-specific questions fetcher based on URL
// shape. URLs that don't match any supported ATS return {status:"unsupported"}
// so the agent doesn't retry them. `hints` lets the caller pass company-level
// context (currently `greenhouseSlug`) that recovers from URLs whose host has
// been stripped by a custom-domain ATS integration.
export async function fetchApplicationQuestions(
  jobSourceUrl: string,
  hints?: QuestionsHints,
): Promise<ApplicationQuestionsEnvelope> {
  const h: QuestionsHints = hints ?? {};
  for (const p of REGISTRY) {
    if (!p.fetchQuestions || !p.matchesQuestions?.(jobSourceUrl, h)) continue;
    const env = await p.fetchQuestions(jobSourceUrl, h);
    // ok/empty/error stamp fetchedAt at their construction sites; a provider
    // returning "unsupported" without a stamp gets one here (the single
    // chokepoint) so needsQuestionsRefresh can retry a stale unsupported.
    if (env.status === "unsupported" && !env.fetchedAt) {
      return { ...env, fetchedAt: new Date().toISOString() };
    }
    return env;
  }
  return { status: "unsupported", fetchedAt: new Date().toISOString() };
}

// Read a detected board. Dispatches between the simple-GET path (Greenhouse /
// Lever / Workable — one JSON fetch, one parse) and the bespoke-fetcher path
// (paged, GraphQL or multi-step). Diagnostics are wired the same way for both
// so the agent's zero-jobs branch sees consistent metadata regardless of
// provider. `opts.sample` only bites on the bespoke path: a simple board is
// one request however it's read.
export async function scrapeViaAts(
  handler: AtsHandler,
  opts?: FetchAllOpts,
): Promise<ScrapeResult> {
  if ("fetchAll" in handler) {
    try {
      return await handler.fetchAll(opts);
    } catch (err) {
      return {
        ok: false,
        error: `${handler.provider}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  const res = await fetchText(handler.jsonUrl, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) return boardFetchFailed(handler.provider, res);
  if (!res.text.trim()) {
    return {
      ok: false,
      error: `${handler.provider} ${handler.jsonUrl}: empty body`,
    };
  }
  try {
    const company = handler.parse(JSON.parse(res.text), handler.jsonUrl);
    return {
      ok: true,
      data: {
        ...company,
        diagnostics: {
          provider: handler.provider,
          fetchedUrl: handler.jsonUrl,
          pageLength: res.text.length,
          pageSnippet: res.text.slice(0, 400),
        },
      },
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof SyntaxError
          ? `${handler.provider} ${handler.jsonUrl}: invalid JSON`
          : `${handler.provider}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
