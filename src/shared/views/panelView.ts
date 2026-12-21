// The whole right panel, as a URL loads it — the shell's first paint and the
// popstate refetch. Built by loadPanelView (server/views/panelView.ts).

import type { DocumentsSubPage, PanelMode } from "@/shared/panelMode";
import type { PanelPath } from "@/shared/panelUrl";
import type { ApplicationView } from "@/shared/views/application";
import type { DiscoveryListView } from "@/shared/views/discoveryList";
import type { FocusedCompanyView } from "@/shared/views/getFocusedCompany";
import type { FocusedJobView } from "@/shared/views/getFocusedJob";
import type { FocusedOpportunityView } from "@/shared/views/getFocusedOpportunity";
import type { ShortlistBoardView } from "@/shared/views/shortlistBoard";

export type PanelView = {
  panelMode: PanelMode;
  company: FocusedCompanyView | null;
  job: FocusedJobView | null;
  opportunity: FocusedOpportunityView | null;
  board: ShortlistBoardView | null;
  application: ApplicationView | null;
  discovery: DiscoveryListView | null;
  documentsSubPage: DocumentsSubPage;
  // Whether this address wants the panel showing. Only the dashboard has both
  // answers (`/` stows it, `/dashboard` opens it); naming any other view IS
  // asking to see it, so they're all true.
  panelOpen: boolean;
};

// Every payload slot empty — the starting point of a view that loads one.
export const NO_PANEL_PAYLOADS = {
  company: null,
  job: null,
  opportunity: null,
  board: null,
  application: null,
  discovery: null,
  documentsSubPage: "index",
} as const;

// The addresses whose view needs nothing loaded: the dashboard (its data is
// already the store's), and Documents and Analytics (each fetches its own on
// mount). The server answers these the same way the client does on Back, so a
// refresh and a Back press land on the same thing.
export type PayloadFreePanelPath = Extract<
  PanelPath,
  { kind: "dashboard" | "documents" | "analytics" }
>;

export function payloadFreePanelView(path: PayloadFreePanelPath): PanelView {
  switch (path.kind) {
    case "dashboard":
      return {
        panelMode: "dashboard",
        ...NO_PANEL_PAYLOADS,
        panelOpen: path.open,
      };
    case "documents":
      return {
        panelMode: "documents",
        ...NO_PANEL_PAYLOADS,
        panelOpen: true,
        documentsSubPage: path.subPage,
      };
    case "analytics":
      return { panelMode: "analytics", ...NO_PANEL_PAYLOADS, panelOpen: true };
  }
}
