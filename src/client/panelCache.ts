// The right panel's pages, kept on file in this tab so opening one again — by a
// link, a chip, Back — paints at once instead of waiting on the server. Keyed by
// the read endpoint's URL, impersonate param included, so an admin's view of
// someone else never shares an entry with their own.
//
// An entry never stands in for the server: opening a page always asks again,
// and the copy on file only covers the wait. What "fresh" decides is whether
// that wait is worth showing — a copy from before the last change anywhere is
// shown with the loading bar running, because it may be about to change.

import {
  shortlistBoardApi,
  type BoardScope,
} from "@/shared/shortlistBoardScope";
import { nowMs } from "@/shared/utils/now";
import type { ApplicationView } from "@/shared/views/application";
import type { DiscoveryListView } from "@/shared/views/discoveryList";
import type { FocusedCompanyView } from "@/shared/views/getFocusedCompany";
import type { FocusedJobView } from "@/shared/views/getFocusedJob";
import type { FocusedOpportunityView } from "@/shared/views/getFocusedOpportunity";
import type { ShortlistBoardView } from "@/shared/views/shortlistBoard";

// A page the panel opens by loading one payload: its mode, and what that mode
// needs to find it. Dashboard, Documents and Analytics aren't here — the first
// is already in the store, the other two fetch their own.
export type PanelTarget =
  | { mode: "company-context"; companyId: string }
  | { mode: "job-detail"; jobId: string }
  | { mode: "opportunity-detail"; opportunityId: string }
  | { mode: "application"; jobId: string }
  | { mode: "shortlist-board"; scope: BoardScope }
  | { mode: "discovery" };

export type PanelPayloads = {
  "company-context": FocusedCompanyView;
  "job-detail": FocusedJobView;
  "opportunity-detail": FocusedOpportunityView;
  application: ApplicationView;
  "shortlist-board": ShortlistBoardView;
  discovery: DiscoveryListView;
};

export function panelTargetApi(target: PanelTarget): string {
  switch (target.mode) {
    case "company-context":
      return `/api/companies/${target.companyId}`;
    case "job-detail":
      return `/api/jobs/${target.jobId}`;
    case "opportunity-detail":
      return `/api/opportunities/${target.opportunityId}`;
    case "application":
      return `/api/jobs/${target.jobId}/application`;
    case "shortlist-board":
      return shortlistBoardApi(target.scope);
    case "discovery":
      return "/api/discovery";
  }
}

// Enough for a long session of browsing; a company page with its roles is the
// big one, at tens of kilobytes.
const MAX_ENTRIES = 120;
// Past this a copy counts as possibly out of date even if nothing here saw a
// change — another tab, another device, or work that finished on its own.
const FRESH_FOR_MS = 5 * 60_000;

type Entry = {
  data: unknown;
  // Which request wrote it, so a slow response can't overwrite a newer one.
  seq: number;
  // The generation it was fetched in; an older one is stale.
  generation: number;
  storedAt: number;
};

export type PanelFetchResult =
  | { status: "ok"; data: unknown }
  // The server says it doesn't exist (any more).
  | { status: "gone" }
  | { status: "failed" };

const entries = new Map<string, Entry>();
const inflight = new Map<string, Promise<PanelFetchResult>>();
// Bumped whenever something may have changed what the server would return for
// pages on file. Entries from an earlier generation are stale.
let generation = 0;
let requestSeq = 0;

export function readPanelPayload(
  url: string,
): { data: unknown; fresh: boolean } | null {
  const entry = entries.get(url);
  if (!entry) return null;
  return {
    data: entry.data,
    fresh:
      entry.generation === generation &&
      nowMs() - entry.storedAt < FRESH_FOR_MS,
  };
}

export function isPanelPayloadLoading(url: string): boolean {
  return inflight.has(url);
}

// Two copies of a page that would render the same. Payloads are plain JSON, so
// their serialisations are a fair comparison.
export function samePanelPayload(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

// Load a page, sharing a request already on its way for the same URL — the
// hover that started it a moment before the click, or a prefetch.
export function fetchPanelPayload(
  url: string,
  priority: RequestPriority = "auto",
): Promise<PanelFetchResult> {
  const pending = inflight.get(url);
  if (pending) return pending;
  const seq = ++requestSeq;
  const fetchedIn = generation;
  const request = fetch(url, { priority })
    .then(async (res): Promise<PanelFetchResult> => {
      if (res.status === 404) {
        entries.delete(url);
        return { status: "gone" };
      }
      if (!res.ok) return { status: "failed" };
      const data: unknown = await res.json();
      store(url, data, seq, fetchedIn);
      return { status: "ok", data };
    })
    .catch((): PanelFetchResult => ({ status: "failed" }))
    .finally(() => {
      if (inflight.get(url) === request) inflight.delete(url);
    });
  inflight.set(url, request);
  return request;
}

// Put what's on screen on file: an edit the user made, a repaint after one of
// Hank's tools. Reopening the page then starts from what was last seen rather
// than from a copy fetched before the edit.
export function rememberPanelPayload(url: string, data: unknown): void {
  if (entries.get(url)?.data === data) return;
  store(url, data, ++requestSeq, generation);
}

// Something changed server-side that could touch any page on file. Requests
// already on their way were asked before it, so later ones don't share them.
export function invalidatePanelCache(): void {
  generation++;
  inflight.clear();
}

function store(url: string, data: unknown, seq: number, fetchedIn: number) {
  const existing = entries.get(url);
  if (existing && existing.seq > seq) return;
  const fetchedThisGeneration = fetchedIn === generation;
  // One page changing underneath its copy means others may have too.
  if (existing && !samePanelPayload(existing.data, data)) generation++;
  entries.delete(url);
  entries.set(url, {
    data,
    seq,
    generation: fetchedThisGeneration ? generation : fetchedIn,
    storedAt: nowMs(),
  });
  if (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) entries.delete(oldest);
  }
}

// Which page each address showed, for Back and Forward: a URL names its page
// by slug, and the copies on file are filed by id.
const pathTargets = new Map<string, PanelTarget>();

export function rememberPanelPath(path: string, target: PanelTarget): void {
  pathTargets.set(path, target);
}

export function panelTargetAt(path: string): PanelTarget | null {
  return pathTargets.get(path) ?? null;
}
