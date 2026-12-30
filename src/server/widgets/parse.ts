// All widget-submission parsers, consolidated. A widget submission is a user
// chat message carrying the hidden <!--widget-response:{...}--> marker; each
// parser turns that marker into a typed, validated submission (or null). These
// are PURE — no DB, no side-effects — which is what lets anything import a
// parser without dragging prisma or risking an import cycle.
//
// What each answer DOES lives in widgets/registry/, one file per kind, and they
// are all dispatched from one place (widgets/answerWidget.ts) before Hank runs.
//
// Marker extraction + JSON.parse is shared via extractWidgetMarker; each parser
// only owns its per-kind field validation.

import { extractWidgetMarker } from "@/shared/widgetMarker";

// ---------------------------------------------------------------------------
// Top-level: settling a negotiation panel. Emitted by the panel's own
// "looks good to me" pill when nothing is left to argue about; answered by
// panels/commitNegotiation.ts, which re-derives that claim first.
// ---------------------------------------------------------------------------

// A board press names its board: a company's by id, or the role search's.
export type CommitNegotiationSubmission =
  | { panel: "discovery" }
  | { panel: "shortlist-board"; companyId: string }
  | { panel: "shortlist-board"; search: true };

export function parseCommitNegotiationSubmission(
  userMessage: string,
): CommitNegotiationSubmission | null {
  const obj = extractWidgetMarker(userMessage);
  if (!obj || obj.kind !== "commit_negotiation") return null;
  if (obj.panel === "discovery") return { panel: "discovery" };
  if (obj.panel === "shortlist-board" && typeof obj.companyId === "string") {
    return { panel: "shortlist-board", companyId: obj.companyId };
  }
  if (obj.panel === "shortlist-board" && obj.search === true) {
    return { panel: "shortlist-board", search: true };
  }
  return null;
}

// ---------------------------------------------------------------------------
// The walkthroughs' own questions: confirm_revive_company (company),
// next_job_picker (company), confirm_application_submit (role).
// ---------------------------------------------------------------------------

type WalkthroughWidgetSubmission =
  | { kind: "confirm_revive_company"; companyId: string; answer: "yes" | "no" }
  | { kind: "confirm_application_submit"; jobId: string }
  | {
      kind: "next_job_picker";
      companyId: string;
      choice: "pick";
      jobId: string;
    }
  | {
      kind: "next_job_picker";
      companyId: string;
      choice: "caught_up";
    };

export function parseWidgetSubmission(
  userMessage: string,
): WalkthroughWidgetSubmission | null {
  const obj = extractWidgetMarker(userMessage);
  if (!obj) return null;
  if (
    obj.kind === "confirm_revive_company" &&
    typeof obj.companyId === "string" &&
    (obj.answer === "yes" || obj.answer === "no")
  ) {
    return {
      kind: "confirm_revive_company",
      companyId: obj.companyId,
      answer: obj.answer,
    };
  }
  if (
    obj.kind === "confirm_application_submit" &&
    typeof obj.jobId === "string"
  ) {
    return { kind: "confirm_application_submit", jobId: obj.jobId };
  }
  if (obj.kind === "next_job_picker" && typeof obj.companyId === "string") {
    if (obj.choice === "pick" && typeof obj.jobId === "string") {
      return {
        kind: "next_job_picker",
        companyId: obj.companyId,
        choice: "pick",
        jobId: obj.jobId,
      };
    }
    if (obj.choice === "caught_up") {
      return {
        kind: "next_job_picker",
        companyId: obj.companyId,
        choice: "caught_up",
      };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Grow-the-watchlist widgets: company_disambiguation (resolve a name collision
// the URL hunter flagged) and just_added_picker (start on what an add just
// landed). Like every answer they're dispatched before Hank runs, so either one
// commits the same way from ANY conversation — growing the watchlist is
// conversational, not a flow of its own. (Picking WHICH companies
// is not a widget at all: it's marks on the discovery panel, relayed as
// panel_edits and settled by Hank's commit_discovery.)
// ---------------------------------------------------------------------------

// A company on its way onto the watchlist. `context` (the search's own case for
// it) and `url` (the board URL the search captured) travel with the name so the
// URL hunter resolves the right company on a name collision. Both optional.
export type PickedCompany = { name: string; context?: string; url?: string };

// One resolved branch of a flagged name collision: the user picked
// which real company the ambiguous name maps to, identified by the verified
// board URL the hunter offered.
export type DisambiguationResolution = {
  companyId: string;
  chosenUrl: string;
  canonicalName: string;
  shortDescription: string;
};

// just_added_picker submission — what the user started on from the card that
// follows an add: a role the search picked, a company discovery added, another
// discovery round, or (when the round added nothing) leaving it. `settled` on
// "done" is how many companies the round decided, which says whether leaving it
// is worth filing away.
export type JustAddedPickerSubmission =
  | { choice: "role"; jobId: string }
  | { choice: "company"; companyId: string }
  | { choice: "find_more" }
  // The companies behind a role search's picks, strongest first.
  | { choice: "similar_companies"; companyIds: string[] }
  | { choice: "done"; settled: number };

export function parseJustAddedPickerSubmission(
  userMessage: string,
): JustAddedPickerSubmission | null {
  const obj = extractWidgetMarker(userMessage);
  if (!obj || obj.kind !== "just_added_picker") return null;
  if (obj.choice === "role" && typeof obj.jobId === "string") {
    return { choice: "role", jobId: obj.jobId };
  }
  if (obj.choice === "company" && typeof obj.companyId === "string") {
    return { choice: "company", companyId: obj.companyId };
  }
  if (obj.choice === "find_more") return { choice: "find_more" };
  if (obj.choice === "similar_companies" && Array.isArray(obj.companyIds)) {
    const companyIds = obj.companyIds.filter(
      (id): id is string => typeof id === "string" && id.length > 0,
    );
    return companyIds.length > 0
      ? { choice: "similar_companies", companyIds }
      : null;
  }
  if (obj.choice === "done") {
    return {
      choice: "done",
      settled: typeof obj.settled === "number" ? obj.settled : 0,
    };
  }
  return null;
}

// company_disambiguation submission — the user resolved one or more flagged name
// collisions. Returns null when the message isn't a disambiguation marker (or
// carried no valid resolutions).
export function parseCompanyDisambiguationSubmission(
  userMessage: string,
): { resolved: DisambiguationResolution[] } | null {
  const obj = extractWidgetMarker(userMessage);
  if (!obj || obj.kind !== "company_disambiguation") return null;
  const resolved = asResolutions(obj.resolved);
  if (resolved.length === 0) return null;
  return { resolved };
}

function asResolutions(v: unknown): DisambiguationResolution[] {
  if (!Array.isArray(v)) return [];
  const out: DisambiguationResolution[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    if (
      typeof o.companyId === "string" &&
      o.companyId.trim() &&
      typeof o.chosenUrl === "string" &&
      o.chosenUrl.trim() &&
      typeof o.canonicalName === "string" &&
      o.canonicalName.trim() &&
      typeof o.shortDescription === "string"
    ) {
      out.push({
        companyId: o.companyId.trim(),
        chosenUrl: o.chosenUrl.trim(),
        canonicalName: o.canonicalName.trim(),
        shortDescription: o.shortDescription.trim(),
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// next_company_picker widget: the between-things "what's next" chooser.
// ---------------------------------------------------------------------------

export type NextCompanyPickerSubmission =
  | { kind: "next_company_picker"; choice: "company"; companyId: string }
  | {
      kind: "next_company_picker";
      choice: "opportunity";
      opportunityId: string;
    }
  // A role with something to do on it (an interview to prepare for or talk
  // through, an offer, an application gone quiet). Picking it opens the job with
  // an opener naming what's owed, and Hank runs that conversation.
  | { kind: "next_company_picker"; choice: "job"; jobId: string }
  // A reminder that's come due: its subject goes on screen and Hank takes it.
  | { kind: "next_company_picker"; choice: "reminder"; reminderId: string }
  | { kind: "next_company_picker"; choice: "add_companies" }
  | { kind: "next_company_picker"; choice: "find_roles" };

export function parseNextCompanyPickerSubmission(
  userMessage: string,
): NextCompanyPickerSubmission | null {
  const obj = extractWidgetMarker(userMessage);
  if (!obj) return null;
  if (obj.kind !== "next_company_picker") return null;
  if (obj.choice === "company" && typeof obj.companyId === "string") {
    return {
      kind: "next_company_picker",
      choice: "company",
      companyId: obj.companyId,
    };
  }
  if (obj.choice === "opportunity" && typeof obj.opportunityId === "string") {
    return {
      kind: "next_company_picker",
      choice: "opportunity",
      opportunityId: obj.opportunityId,
    };
  }
  if (obj.choice === "job" && typeof obj.jobId === "string") {
    return {
      kind: "next_company_picker",
      choice: "job",
      jobId: obj.jobId,
    };
  }
  if (obj.choice === "reminder" && typeof obj.reminderId === "string") {
    return {
      kind: "next_company_picker",
      choice: "reminder",
      reminderId: obj.reminderId,
    };
  }
  if (obj.choice === "add_companies") {
    return { kind: "next_company_picker", choice: "add_companies" };
  }
  if (obj.choice === "find_roles") {
    return { kind: "next_company_picker", choice: "find_roles" };
  }
  return null;
}
