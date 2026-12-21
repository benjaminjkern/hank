// Which view goes on screen. Loads a detail view and emits the `show` /
// `panel_mode` events that move the right panel to it — the one dispatcher every
// show_* tool and deterministic mutator goes through.

import type { Entry } from "@/server/contracts";
import { getFocusedCompanyView } from "@/server/views/getFocusedCompany";
import { getFocusedJobView } from "@/server/views/getFocusedJob";
import { getFocusedOpportunityView } from "@/server/views/getFocusedOpportunity";
import type { UiEvent } from "@/shared/chatStream";
import type { BoardScope } from "@/shared/shortlistBoardScope";
import type { ApplicationView } from "@/shared/views/application";
import type { DiscoveryListView } from "@/shared/views/discoveryList";
import type { ShortlistBoardView } from "@/shared/views/shortlistBoard";

import { loadApplicationView } from "../views/application";
import { loadDiscoveryList } from "../views/discoveryList";
import { loadShortlistBoard } from "../views/shortlistBoard";

// Which entity to put on screen. An empty target ({}) is the dashboard.
export type ShowTarget = {
  companyId?: string | null;
  jobId?: string | null;
  opportunityId?: string | null;
};

// Emit the panel-switch events for an EXPLICIT entity (no session-slot read, no
// session write) so a show_* tool / deterministic mutator
// can put that entity's detail page on the user's screen without touching focus.
// Emits a `show` event (updates only the client's viewed*/panelMode, never the
// sticky focus pill) + a `panel_mode`, using the same job > opportunity >
// company precedence. Loads only the requested entity; the others stay null.
export async function buildShowEvents(
  userId: string,
  // Omit to fall back to the dashboard (after a wrap, a what's-next render, or
  // a stale-entity fallback).
  target: ShowTarget = {},
): Promise<{
  events: UiEvent[];
  mode: string;
  company: Awaited<ReturnType<typeof getFocusedCompanyView>>;
  job: Awaited<ReturnType<typeof getFocusedJobView>>;
  opportunity: Awaited<ReturnType<typeof getFocusedOpportunityView>>;
}> {
  const [company, job, opportunity] = await Promise.all([
    target.companyId
      ? getFocusedCompanyView(userId, target.companyId)
      : Promise.resolve(null),
    target.jobId
      ? getFocusedJobView(userId, target.jobId)
      : Promise.resolve(null),
    target.opportunityId
      ? getFocusedOpportunityView(userId, target.opportunityId)
      : Promise.resolve(null),
  ]);

  const mode:
    "dashboard" | "company-context" | "job-detail" | "opportunity-detail" = job
    ? "job-detail"
    : opportunity
      ? "opportunity-detail"
      : company
        ? "company-context"
        : "dashboard";

  return {
    events: [
      {
        type: "show",
        company,
        job,
        opportunity,
        board: null,
        application: null,
        discovery: null,
      },
      { type: "panel_mode", mode },
    ],
    mode,
    company,
    job,
    opportunity,
  };
}

// Sibling builder for the shortlist board — a SEPARATE entry rather than a new
// arm in buildShowEvents, because that one derives its mode from WHICH entity
// loaded and a per-company board is indistinguishable from company-context
// under that rule (and a search's board names no entity at all). Returns no
// events when there is no such board.
export async function buildShortlistBoardEvents(
  userId: string,
  scope: BoardScope,
): Promise<{ events: UiEvent[]; board: ShortlistBoardView | null }> {
  const board = await loadShortlistBoard(userId, scope);
  if (!board) return { events: [], board: null };
  return {
    events: [
      {
        type: "show",
        company: null,
        job: null,
        opportunity: null,
        board,
        application: null,
        discovery: null,
      },
      { type: "panel_mode", mode: "shortlist-board" },
    ],
    board,
  };
}

// Sibling builder for the discovery list. Separate for a stronger version of
// the board's reason: discovery names no entity AT ALL — a list of companies
// that aren't on the watchlist yet is exactly what buildShowEvents has nothing
// to key on.
export async function buildDiscoveryEvents(
  userId: string,
): Promise<{ events: UiEvent[]; discovery: DiscoveryListView }> {
  const discovery = await loadDiscoveryList(userId);
  return {
    events: [
      {
        type: "show",
        company: null,
        job: null,
        opportunity: null,
        board: null,
        application: null,
        discovery,
      },
      { type: "panel_mode", mode: "discovery" },
    ],
    discovery,
  };
}

// Sibling builder for a job's application page, separate for the same reason
// the board's is: buildShowEvents picks its mode from WHICH entity loaded, and
// an application is indistinguishable from its job under that rule.
export async function buildApplicationEvents(
  userId: string,
  jobId: string,
): Promise<{ events: UiEvent[]; application: ApplicationView | null }> {
  const application = await loadApplicationView(userId, jobId);
  if (!application) return { events: [], application: null };
  return {
    events: [
      {
        type: "show",
        company: null,
        job: null,
        opportunity: null,
        board: null,
        application,
        discovery: null,
      },
      { type: "panel_mode", mode: "application" },
    ],
    application,
  };
}

// Entry → ShowTarget. A discovery entry names no entity and neither does
// an absent one, so both open the dashboard.
export function showTargetFor(entry: Entry | undefined): ShowTarget {
  if (entry?.kind === "company_walkthrough") {
    return { companyId: entry.companyId };
  }
  if (entry?.kind === "work_on_job") return { jobId: entry.jobId };
  if (entry?.kind === "opportunity") {
    return { opportunityId: entry.opportunityId };
  }
  return {};
}
