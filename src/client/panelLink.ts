
import { useChatStore } from "@/client/chatStore";
import {
  fetchPanelPayload,
  isPanelPayloadLoading,
  panelTargetApi,
  readPanelPayload,
  type PanelTarget,
} from "@/client/panelCache";
import { withImpersonate } from "@/shared/impersonation";

import type { RefCallback } from "react";

// Everything a control that opens a panel page needs, spread onto it:
//
//   <ListRow {...panelLink({ mode: "job-detail", jobId })}>
//
// The click opens the page. While the control is on screen, the page it opens
// is fetched in the background, so the click usually paints at once; pointing
// at it or tabbing to it fetches it straight away.
export function panelLink(target: PanelTarget): {
  ref: RefCallback<HTMLElement>;
  onClick: () => void;
  onPointerEnter: () => void;
  onFocus: () => void;
} {
  const url = targetUrl(target);
  return {
    ref: watchFor(url),
    onClick: () => void useChatStore.getState().openPanel(target),
    onPointerEnter: () => prefetchNow(url),
    onFocus: () => prefetchNow(url),
  };
}

function targetUrl(target: PanelTarget): string {
  return withImpersonate(
    panelTargetApi(target),
    useChatStore.getState().impersonateSessionId,
  );
}

// Pointed at: worth a request unless a current copy is on file or one is
// already on its way.
function prefetchNow(url: string) {
  if (isPanelPayloadLoading(url) || readPanelPayload(url)?.fresh) return;
  void fetchPanelPayload(url);
}

// ---- on screen ----------------------------------------------------------

// How many background fetches run at once. Low, so they never crowd out what
// the user clicked.
const CONCURRENCY = 2;
// How long a link has to stay in view before it's fetched, so scrolling past a
// list doesn't fetch every row in it.
const DWELL_MS = 200;

const urlOf = new WeakMap<Element, string>();
const inView = new Set<Element>();
const inViewCount = new Map<string, number>();
const queue: string[] = [];
let running = 0;
let pumpTimer: ReturnType<typeof setTimeout> | null = null;
let observer: IntersectionObserver | null = null;

// One callback per URL, so a re-render hands React the same ref and nothing is
// re-observed. React 19 calls the returned cleanup when the element goes.
const refFor = new Map<string, RefCallback<HTMLElement>>();

function watchFor(url: string): RefCallback<HTMLElement> {
  // A server render attaches no refs, and this map would only grow there.
  if (typeof window === "undefined") return noRef;
  let ref = refFor.get(url);
  if (!ref) {
    ref = (el) => {
      const io = el && getObserver();
      if (!io) return;
      urlOf.set(el, url);
      io.observe(el);
      return () => {
        io.unobserve(el);
        leaveView(el);
      };
    };
    refFor.set(url, ref);
  }
  return ref;
}

function noRef() {}

function getObserver(): IntersectionObserver | null {
  if (observer) return observer;
  if (typeof IntersectionObserver === "undefined") return null;
  observer = new IntersectionObserver((records) => {
    for (const record of records) {
      if (record.isIntersecting) enterView(record.target);
      else leaveView(record.target);
    }
  });
  return observer;
}

function enterView(el: Element) {
  const url = urlOf.get(el);
  if (url === undefined || inView.has(el)) return;
  inView.add(el);
  inViewCount.set(url, (inViewCount.get(url) ?? 0) + 1);
  // Only a page with no copy at all is fetched for being on screen; a stale
  // copy waits for a hover or the click.
  if (readPanelPayload(url) || isPanelPayloadLoading(url)) return;
  if (savesData()) return;
  queue.push(url);
  schedulePump();
}

function leaveView(el: Element) {
  if (!inView.delete(el)) return;
  const url = urlOf.get(el);
  if (url === undefined) return;
  const left = (inViewCount.get(url) ?? 1) - 1;
  if (left > 0) inViewCount.set(url, left);
  else inViewCount.delete(url);
}

function schedulePump() {
  if (pumpTimer !== null) return;
  pumpTimer = setTimeout(() => {
    pumpTimer = null;
    pump();
  }, DWELL_MS);
}

function pump() {
  while (running < CONCURRENCY) {
    const url = queue.shift();
    if (url === undefined) return;
    // Scrolled away, or fetched another way while it waited.
    if (!inViewCount.has(url)) continue;
    if (readPanelPayload(url) || isPanelPayloadLoading(url)) continue;
    running++;
    void fetchPanelPayload(url, "low").finally(() => {
      running--;
      pump();
    });
  }
}

// The browser's "reduce data usage" setting.
function savesData(): boolean {
  const connection = (navigator as { connection?: { saveData?: boolean } })
    .connection;
  return connection?.saveData === true;
}
