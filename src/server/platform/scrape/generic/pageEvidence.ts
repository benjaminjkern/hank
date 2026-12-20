// What recon reads instead of the page.
//
// A careers page is routinely 300KB of HTML wrapping a 400-character answer.
// Sending that to a model is the expensive way to fail: it blows the context,
// buries the signal, and invites the model to transcribe postings instead of
// describing where they live. So we send a TABLE OF CONTENTS — every JSON blob
// as a structural OUTLINE (key names, types, one truncated sample value), the
// distinct URL-ish literals, a DOM skeleton of the repeated structure, the
// page's links grouped by where they point, and what the deterministic probe
// already tried.
//
// The outline is the whole trick: `props.pageProps.jobs[] (142) { id:number,
// title:string("Senior Backend Engineer"), slug:string(…) }` is ~400 chars and
// contains literally everything needed to author the field mapping, from a blob
// that was 300KB.
//
// This does I/O, so it is NOT part of the sub-agent def (a def's userContent is
// pure and synchronous). The caller — procedures/registry/reconBoard/ — builds
// it and hands it in.

import { truncate } from "@/shared/utils/text";

import { fetchText } from "../ats/shared";
import { htmlHeaders } from "../recipe/runRecipe";

import { harvestBlobs } from "./blobs";
import { scriptUrlCandidates } from "./genericProbe";
import { outlineOf } from "./outline";
import { fetchRobots, sitemapLocs } from "./sitemap";

const FETCH_TIMEOUT_MS = 10_000;
// Per-section budgets. The total is what keeps a recon turn affordable; the
// split is what stops one enormous blob from crowding out the DOM skeleton.
const BUDGET = {
  blobs: 3_000,
  scriptUrls: 1_000,
  dom: 4_000,
  head: 600,
  links: 1_800,
};
// Below this an outline is a header and a few keys — not worth the line.
const MIN_OUTLINE_CHARS = 400;

export type PageEvidence = {
  url: string;
  // Whether the page could be fetched at all. False is itself the finding — a
  // 403 on a plain fetch usually means bot protection, not a missing board.
  fetched: boolean;
  probeReport: string;
  blobOutlines: string;
  scriptUrls: string;
  domSkeleton: string;
  linkShapes: string;
  headLinks: string;
  sitemapSummary: string;
};

export async function buildPageEvidence(
  url: string,
  probeTried: string[],
): Promise<PageEvidence> {
  const res = await fetchText(
    url,
    { headers: htmlHeaders() },
    FETCH_TIMEOUT_MS,
  );
  const probeReport =
    probeTried.length > 0
      ? probeTried.map((t) => `- ${t}`).join("\n")
      : "- (not run)";

  if (!res.ok) {
    return {
      url,
      fetched: false,
      probeReport,
      blobOutlines: `(page fetch failed: ${res.error})`,
      scriptUrls: "",
      domSkeleton: "",
      linkShapes: "",
      headLinks: "",
      sitemapSummary: await sitemapSummary(url),
    };
  }

  const html = res.text;
  return {
    url,
    fetched: true,
    probeReport,
    blobOutlines: renderBlobOutlines(html),
    scriptUrls: renderScriptUrls(html, url),
    domSkeleton: renderDomSkeleton(html),
    linkShapes: renderLinkShapes(html, url),
    headLinks: renderHeadLinks(html),
    sitemapSummary: await sitemapSummary(url),
  };
}

// -- blob outlines ------------------------------------------------------------

function renderBlobOutlines(html: string): string {
  const blobs = harvestBlobs(html);
  if (blobs.length === 0) return "(no JSON blobs found in the page)";
  const parts: string[] = [];
  let used = 0;
  for (const blob of blobs) {
    const spec = JSON.stringify(blob.spec);
    const outline = outlineOf(blob.value);
    const block = `## ${blob.label}\naddress: ${spec}\n${outline}`;
    const room = BUDGET.blobs - used;
    if (block.length > room) {
      // Cut rather than dropped: the page's largest blob is usually the one
      // holding the board, and its top levels are still an address.
      const shown =
        room >= MIN_OUTLINE_CHARS
          ? [`${block.slice(0, room)}\n… (outline cut here)`]
          : [];
      const omitted = blobs.length - parts.length - shown.length;
      parts.push(
        ...shown,
        ...(omitted > 0 ? [`(${omitted} more blobs omitted)`] : []),
      );
      break;
    }
    used += block.length;
    parts.push(block);
  }
  return parts.join("\n\n");
}

// -- the other sections -------------------------------------------------------

function renderScriptUrls(html: string, boardUrl: string): string {
  const urls = scriptUrlCandidates(html, boardUrl);
  if (urls.length === 0) return "(no API-ish URLs in inline scripts)";
  const lines = urls.map((u) => `- ${u}`).join("\n");
  return lines.length > BUDGET.scriptUrls
    ? `${lines.slice(0, BUDGET.scriptUrls)}\n…`
    : lines;
}

// Find the deepest element whose children repeat with a stable class signature
// — a list of postings looks like this whatever framework drew it — and print
// the group plus one truncated sample row. This is what makes an `html` recipe
// authorable without seeing the page.
function renderDomSkeleton(html: string): string {
  const groups = new Map<string, { count: number; sample: string }>();
  for (const m of html.matchAll(
    /<(li|article|tr|div|a)\b([^>]*class\s*=\s*"([^"]+)"[^>]*)>/gi,
  )) {
    const tag = m[1].toLowerCase();
    const classes = m[3]
      .split(/\s+/)
      .filter((c) => c && !/\d{3,}|^css-|^sc-/.test(c))
      .slice(0, 3)
      .join(".");
    if (!classes) continue;
    const key = `${tag}.${classes}`;
    const existing = groups.get(key);
    if (existing) {
      existing.count++;
    } else {
      groups.set(key, {
        count: 1,
        sample: truncate(html.slice(m.index ?? 0, (m.index ?? 0) + 400), 400),
      });
    }
  }
  const repeated = [...groups.entries()]
    .filter(([, g]) => g.count >= 3)
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 6);
  if (repeated.length === 0) return "(no repeated DOM structure detected)";

  let out = "";
  for (const [selector, group] of repeated) {
    const block = `${selector} × ${group.count}\n  sample: ${group.sample.replace(/\s+/g, " ")}\n`;
    if (out.length + block.length > BUDGET.dom) break;
    out += block;
  }
  return out.trim();
}

// Where the page's links point, grouped by the shape of the address. The class
// skeleton above keys on class names, and on utility-class markup a posting
// link and a nav link carry the same ones — but forty links that differ only in
// their last path segment are a list of something, whatever they're styled as.
const MIN_LINKS_PER_SHAPE = 3;
const MAX_LINK_SHAPES = 6;

function renderLinkShapes(html: string, pageUrl: string): string {
  const shapes = new Map<string, { hrefs: Set<string>; openTag: string }>();
  for (const m of html.matchAll(/<a\b[^>]*\shref\s*=\s*"([^"#]+)[^>]*>/gi)) {
    const shape = linkShape(m[1], pageUrl);
    if (!shape) continue;
    const group = shapes.get(shape);
    if (group) group.hrefs.add(m[1]);
    else shapes.set(shape, { hrefs: new Set([m[1]]), openTag: m[0] });
  }
  const repeated = [...shapes.entries()]
    .filter(([, group]) => group.hrefs.size >= MIN_LINKS_PER_SHAPE)
    .sort((a, b) => b[1].hrefs.size - a[1].hrefs.size)
    .slice(0, MAX_LINK_SHAPES);
  if (repeated.length === 0) return "";

  let out = "";
  for (const [shape, group] of repeated) {
    const examples = [...group.hrefs].slice(0, 2).join(" · ");
    const block = `${shape} × ${group.hrefs.size}\n  ${truncate(group.openTag.replace(/\s+/g, " "), 260)}\n  e.g. ${truncate(examples, 220)}\n`;
    if (out.length + block.length > BUDGET.links) break;
    out += block;
  }
  return out.trim();
}

// The address with its last path segment and its query VALUES wildcarded:
// `/jobs/123-engineer` and `/jobs/456-designer` are both `/jobs/*`. The host is
// kept only when the link leaves the page's own.
function linkShape(href: string, pageUrl: string): string | null {
  let url: URL;
  let page: URL;
  try {
    page = new URL(pageUrl);
    url = new URL(href, page);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  const path = [...segments.slice(0, -1), "*"].join("/");
  const keys = [...url.searchParams.keys()];
  const query =
    keys.length > 0 ? `?${keys.map((k) => `${k}=*`).join("&")}` : "";
  const host = url.host === page.host ? "" : `${url.protocol}//${url.host}`;
  return `${host}/${path}${query}`;
}

function renderHeadLinks(html: string): string {
  const lines: string[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    if (/rel\s*=\s*["'](alternate|canonical)["']/i.test(m[0])) {
      lines.push(`- ${m[0].replace(/\s+/g, " ")}`);
    }
  }
  const text = lines.slice(0, 20).join("\n");
  return text.length > BUDGET.head ? `${text.slice(0, BUDGET.head)}\n…` : text;
}

async function sitemapSummary(url: string): Promise<string> {
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return "(unparseable URL)";
  }
  const robots = await fetchRobots(origin);
  const target = robots.sitemaps[0] ?? `${origin}/sitemap.xml`;
  const res = await fetchText(
    target,
    { headers: { Accept: "application/xml,*/*" } },
    FETCH_TIMEOUT_MS,
  );
  if (!res.ok) return `no readable sitemap at ${target}`;
  const locs = sitemapLocs(res.text);
  if (locs.length === 0) return `${target}: no <loc> entries`;
  // Group by first path segment so "340 of these look like /jobs/<slug>" is
  // visible without listing 1,400 URLs.
  const buckets = new Map<string, number>();
  for (const loc of locs) {
    try {
      const seg = new URL(loc).pathname.split("/").filter(Boolean)[0] ?? "/";
      buckets.set(seg, (buckets.get(seg) ?? 0) + 1);
    } catch {
      /* skip unparseable */
    }
  }
  const top = [...buckets.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([seg, n]) => `/${seg} (${n})`)
    .join(", ");
  return `${target}: ${locs.length} URLs — ${top}${
    robots.disallow.length > 0
      ? `\nrobots.txt disallows: ${robots.disallow.slice(0, 6).join(", ")}`
      : ""
  }`;
}
