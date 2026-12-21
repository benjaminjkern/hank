// The whole right panel, loaded from a URL. Feeds the shell's first paint and
// the popstate refetch, so a reload and a Back press land on identical state.
// The payload type is shared/views/panelView.ts.
//
// Sibling of showEvents.ts rather than an arm on it: buildShowEvents derives its
// mode from WHICH ENTITY loaded, which can't express the board or the
// application (hence its own sibling builders). A URL names the mode outright,
// so this dispatches on the route and reuses the same leaf loaders.

import {
  resolveCompanyBySlug,
  resolveJobBySlug,
  resolveOpportunityBySlug,
} from "@/server/entities/resolveBySlug";
import type { PanelPath } from "@/shared/panelUrl";
import { SEARCH_SCOPE, companyScope } from "@/shared/shortlistBoardScope";
import {
  NO_PANEL_PAYLOADS,
  payloadFreePanelView,
  type PanelView,
} from "@/shared/views/panelView";

import { loadApplicationView } from "./application";
import { loadDiscoveryList } from "./discoveryList";
import { getFocusedCompanyView } from "./getFocusedCompany";
import { getFocusedJobView } from "./getFocusedJob";
import { getFocusedOpportunityView } from "./getFocusedOpportunity";
import { loadShortlistBoard } from "./shortlistBoard";

// The dashboard with the panel stowed — also where an unresolvable address
// degrades to, since a slug that's gone shouldn't fling a panel open.
export const DASHBOARD_PANEL_VIEW: PanelView = payloadFreePanelView({
  kind: "dashboard",
  open: false,
});

// Anything that doesn't resolve — a slug that's gone, a role the user doesn't
// track, someone else's lead — degrades to the dashboard rather than 404ing,
// and the client rewrites the URL to match.
export async function loadPanelView(
  userId: string,
  path: PanelPath,
): Promise<PanelView> {
  switch (path.kind) {
    case "dashboard":
    case "documents":
    case "analytics":
      return payloadFreePanelView(path);

    // Agent-opened in practice, but addressable so a refresh mid-marking lands
    // back on the list rather than the dashboard.
    case "discovery": {
      const discovery = await loadDiscoveryList(userId);
      return {
        panelMode: "discovery",
        ...NO_PANEL_PAYLOADS,
        panelOpen: true,
        discovery,
      };
    }

    // A bare segment is a company or a lead; companies win, so a slug that
    // collides across the two makes the lead unreachable by URL.
    case "entity": {
      const company = await loadCompany(userId, path.entity);
      if (company)
        return {
          panelMode: "company-context",
          ...NO_PANEL_PAYLOADS,
          panelOpen: true,
          company,
        };
      const opportunity = await loadOpportunity(userId, path.entity);
      return opportunity
        ? {
            panelMode: "opportunity-detail",
            ...NO_PANEL_PAYLOADS,
            panelOpen: true,
            opportunity,
          }
        : DASHBOARD_PANEL_VIEW;
    }

    case "shortlist": {
      const resolved = await resolveCompanyBySlug(userId, path.company);
      if (!resolved.ok) return DASHBOARD_PANEL_VIEW;
      const board = await loadShortlistBoard(
        userId,
        companyScope(resolved.value.id),
      );
      return board
        ? {
            panelMode: "shortlist-board",
            ...NO_PANEL_PAYLOADS,
            panelOpen: true,
            board,
          }
        : DASHBOARD_PANEL_VIEW;
    }

    // Gone once the search is settled, so a stale address lands on the
    // dashboard like any other.
    case "search": {
      const board = await loadShortlistBoard(userId, SEARCH_SCOPE);
      return board
        ? {
            panelMode: "shortlist-board",
            ...NO_PANEL_PAYLOADS,
            panelOpen: true,
            board,
          }
        : DASHBOARD_PANEL_VIEW;
    }

    // The company segment is decorative — Job.slug is globally unique, so the
    // role resolves on its own and the client canonicalizes a stale one away.
    case "job": {
      const resolved = await resolveJobBySlug(userId, path.job);
      if (!resolved.ok) return DASHBOARD_PANEL_VIEW;
      const job = await getFocusedJobView(userId, resolved.value.id);
      return job
        ? {
            panelMode: "job-detail",
            ...NO_PANEL_PAYLOADS,
            panelOpen: true,
            job,
          }
        : DASHBOARD_PANEL_VIEW;
    }

    case "application": {
      const resolved = await resolveJobBySlug(userId, path.job);
      if (!resolved.ok) return DASHBOARD_PANEL_VIEW;
      const application = await loadApplicationView(userId, resolved.value.id);
      return application
        ? {
            panelMode: "application",
            ...NO_PANEL_PAYLOADS,
            panelOpen: true,
            application,
          }
        : DASHBOARD_PANEL_VIEW;
    }
  }
}

async function loadCompany(userId: string, slug: string) {
  const resolved = await resolveCompanyBySlug(userId, slug);
  if (!resolved.ok) return null;
  return await getFocusedCompanyView(userId, resolved.value.id);
}

async function loadOpportunity(userId: string, slug: string) {
  const resolved = await resolveOpportunityBySlug(userId, slug);
  if (!resolved.ok) return null;
  return await getFocusedOpportunityView(userId, resolved.value.id);
}
