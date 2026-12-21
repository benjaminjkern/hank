// The right panel as the persona's browser would hold it: where it is, the URL
// path that rides with each message, and the text of what it shows.
//
// The panel moves only when a turn says so (`show` + `panel_mode`) and
// otherwise stays put, so the state is carried from turn to turn. The three
// lists a user reads and marks up — companies found, a shortlist board, an
// application — are re-loaded from the same views the panel fetches, because a
// list Hank re-marks after putting it up changes on a real screen too.
//
// The persona can't click inside the panel, so each list ends by saying that
// answering in chat is how to respond to it. That is the typed path a real
// user has too, and it is the one that exercises Hank.

import { loadApplicationView } from "@/server/views/application";
import { loadDiscoveryList } from "@/server/views/discoveryList";
import { loadShortlistBoard } from "@/server/views/shortlistBoard";
import type { UiEvent } from "@/shared/chatStream";
import type { PanelMode } from "@/shared/panelMode";
import { panelUrl } from "@/shared/panelUrl";
import type { ShortlistBoardTier } from "@/shared/shortlistBoardTiers";
import { indent } from "@/shared/utils/text";
import type { ApplicationView } from "@/shared/views/application";
import type { DiscoveryListView } from "@/shared/views/discoveryList";
import type { ShortlistBoardView } from "@/shared/views/shortlistBoard";

type ShowEvent = Extract<UiEvent, { type: "show" }>;

export type PanelState = {
  mode: PanelMode;
  // The last thing a turn put on screen. Null until something has.
  shown: ShowEvent | null;
};

// A first visit: the dashboard, with the panel still stowed.
export const UNOPENED_PANEL: PanelState = { mode: "dashboard", shown: null };

export function afterUiEvent(state: PanelState, event: UiEvent): PanelState {
  if (event.type === "show") return { ...state, shown: event };
  return { ...state, mode: event.mode };
}

// What the client sends as `panelPath`, so "this one" resolves on Hank's side
// exactly as it does for a real user.
export function panelPathOf(state: PanelState): string | undefined {
  return (
    panelUrl({
      panelMode: state.mode,
      viewedCompany: state.shown?.company ?? null,
      viewedJob: state.shown?.job ?? null,
      viewedOpportunity: state.shown?.opportunity ?? null,
      viewedBoard: state.shown?.board ?? null,
      viewedApplication: state.shown?.application ?? null,
      documentsNav: { subPage: "index" },
      rightCollapsed: state.shown === null,
    }) ?? undefined
  );
}

const ANSWER_IN_CHAT =
  "(You can't click inside the side panel here. To respond to it, type in the chat: name what to keep, drop or change, ask about one, or say it looks good.)";

export async function describePanel(
  userId: string,
  state: PanelState,
): Promise<string> {
  const shown = state.shown;
  switch (state.mode) {
    case "discovery":
      return discoveryText(await loadDiscoveryList(userId));
    case "shortlist-board": {
      const scope = shown?.board?.scope;
      const board = scope ? await loadShortlistBoard(userId, scope) : null;
      return board
        ? boardText(board)
        : "(Side panel: a list of roles, but it came up empty)";
    }
    case "application": {
      const jobId = shown?.application?.jobId;
      const view = jobId ? await loadApplicationView(userId, jobId) : null;
      return view
        ? applicationText(view)
        : "(Side panel: an application page, but it came up empty)";
    }
    case "job-detail":
      return shown?.job
        ? `(Side panel: the role "${shown.job.title}" is open)`
        : "(Side panel: a role's page)";
    case "opportunity-detail":
      return shown?.opportunity
        ? `(Side panel: the lead "${shown.opportunity.label}" is open)`
        : "(Side panel: a lead's page)";
    case "company-context":
      return shown?.company
        ? `(Side panel: ${shown.company.name}'s company page is open)`
        : "(Side panel: a company's page)";
    default:
      return "(Side panel: your dashboard of watched companies)";
  }
}

function discoveryText(list: DiscoveryListView): string {
  if (list.rows.length === 0) {
    return "(Side panel: the list of companies to add is empty)";
  }
  const rows = list.rows.map((r) =>
    [
      `  [${r.checked ? "x" : " "}] ${r.name} — ${r.reason}`,
      r.summary ? `      ${r.summary}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
  );
  return [
    `(Side panel: "Companies to add" — ${list.rows.length} companies Hank found, each with a checkbox. The checked ones are added when you agree to the list.)`,
    ...rows,
    ANSWER_IN_CHAT,
  ].join("\n");
}

const TIER_HEADINGS: Record<ShortlistBoardTier, string> = {
  picks: "Picks — apply to these",
  borderline: "Worth a look",
  undecided: "Not decided yet",
  notReadYet: "Not read yet",
  onHold: "On hold",
  pass: "Passing on — closed when you agree to the list",
};

function boardText(board: ShortlistBoardView): string {
  const title =
    board.scope.kind === "company"
      ? `roles at ${board.scope.companyName}`
      : "roles from your search";
  const groups = board.tiers.map(({ tier, rows }) =>
    [
      `${TIER_HEADINGS[tier]} (${rows.length}):`,
      ...rows.map((row) => {
        const facts = [row.company?.name, row.location, row.compensation]
          .filter(Boolean)
          .join(", ");
        return `  - ${row.title}${facts ? ` (${facts})` : ""}${row.reason ? ` — ${row.reason}` : ""}`;
      }),
    ].join("\n"),
  );
  return [
    `(Side panel: ${title}, sorted into groups.)`,
    ...groups,
    ANSWER_IN_CHAT,
  ].join("\n");
}

const ITEM_STATUS_WORDS: Record<
  ApplicationView["items"][number]["status"],
  string
> = {
  written_by_you: "you wrote this",
  drafted: "Hank's draft",
  needs_you: "needs your input",
  empty: "nothing written",
};

function applicationText(view: ApplicationView): string {
  const header = `(Side panel: your application for "${view.jobTitle}" at ${view.companyName}${view.submitted ? " — marked as submitted" : ""}.)`;
  if (view.formUnreadable) {
    return `${header}\n  The form's questions couldn't be read.`;
  }
  const items = view.items.map((item) =>
    [
      `  ${item.label}${item.required ? " (required)" : ""} — ${ITEM_STATUS_WORDS[item.status]}`,
      item.text ? indent(item.text, 6) : null,
      !item.text && item.note ? `      ${item.note}` : null,
      ...item.findings
        .filter((f) => f.tone !== "answered")
        .map((f) => `      Note on this: ${f.note}`),
    ]
      .filter(Boolean)
      .join("\n"),
  );
  return [
    header,
    ...(items.length > 0 ? items : ["  The form asks for nothing to write."]),
    ANSWER_IN_CHAT,
  ].join("\n");
}
