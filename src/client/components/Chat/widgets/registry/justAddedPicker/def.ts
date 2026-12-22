import { defineWidget, normRef, widgetMarker } from "../defineWidget";

import type { JustAddedPickerPayload } from "../../types";

// Like the other pickers, the live card is confirm-first but this projection is
// the full numbered list, so the harness can pick any row, not just the first.
export const justAddedPickerDef = defineWidget<JustAddedPickerPayload>({
  kind: "just_added_picker",
  toText: (p) => {
    const lines = rowsOf(p).map((r, i) => `  ${i + 1}. ${r.label}`);
    if (p.source === "role_search") {
      return `[The roles you picked — which do you want to start on?\n${lines.join("\n")}\n  Or "similar" to find more companies like these]`;
    }
    if (lines.length === 0) {
      return `[Nothing was added this round. "more" to find more companies, or "done"]`;
    }
    return `[Added to your watchlist — which do you want to start with?\n${lines.join("\n")}\n  Or "more" to find more companies]`;
  },
  harness: {
    actionHint:
      'widget_action with optionRef = a row number to start on it; on a company card, "more" to find more companies (or "done" when nothing was added); on a roles card, "similar" to find companies like the ones picked. Or send_message.',
    multiSelect: false,
    translate: (p, action) => {
      const r = normRef(action.optionRef);
      if (p.source === "discovery" && r.startsWith("m")) {
        return widgetMarker(
          { kind: "just_added_picker", choice: "find_more" },
          "[Find more]",
        );
      }
      if (
        p.source === "discovery" &&
        p.companies.length === 0 &&
        (r.startsWith("d") || r.startsWith("n"))
      ) {
        return widgetMarker(
          { kind: "just_added_picker", choice: "done", settled: p.passedCount },
          "[Done adding]",
        );
      }
      if (p.source === "role_search" && r.startsWith("s")) {
        return widgetMarker(
          {
            kind: "just_added_picker",
            choice: "similar_companies",
            companyIds: [...new Set(p.roles.map((role) => role.companyId))],
          },
          "[Find similar companies]",
        );
      }
      const rows = rowsOf(p);
      const n = Number(action.optionRef);
      if (!Number.isInteger(n) || n < 1 || n > rows.length) {
        return {
          error: `unrecognized just_added_picker optionRef: ${action.optionRef}`,
        };
      }
      const row = rows[n - 1];
      return widgetMarker(row.submission, `[Start with ${row.label}]`);
    },
  },
});

// The numbered list the text shows and the harness picks from, in one order so
// a number means the same row in both.
function rowsOf(p: JustAddedPickerPayload) {
  if (p.source === "role_search") {
    return p.roles.map((r) => ({
      label: `${r.title} at ${r.companyName}`,
      submission: {
        kind: "just_added_picker" as const,
        choice: "role" as const,
        jobId: r.jobId,
      },
    }));
  }
  return p.companies.map((c) => ({
    label: c.description ? `${c.name} — ${c.description}` : c.name,
    submission: {
      kind: "just_added_picker" as const,
      choice: "company" as const,
      companyId: c.companyId,
    },
  }));
}
