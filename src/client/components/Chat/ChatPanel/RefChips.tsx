import styled from "styled-components";

import { pressable } from "@/client/components/ui/interaction";
import type { PanelTarget } from "@/client/panelCache";
import { panelLink } from "@/client/panelLink";
import { SEARCH_SCOPE } from "@/shared/shortlistBoardScope";
import { tint } from "@/shared/theme";

// Inline chip for a `<job-ref/>` token — clicking opens the job-detail view
// in the right panel without touching Hank's focus (per the focus-vs-view
// rule in docs/architecture.md). Label is captured at send time, so the
// chip stays readable after a rename or hard-delete; a click on a role that's
// gone leaves the panel where it was.
const JobRefChipButton = styled.button`
  display: inline-flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.xs};
  padding: 1px 9px;
  margin: 0 2px;
  border-radius: 999px;
  background: ${({ theme }) => tint(theme.colors.accent, 14)};
  color: ${({ theme }) => theme.colors.accent};
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  vertical-align: baseline;
  ${pressable}

  &:hover {
    background: ${({ theme }) => tint(theme.colors.accent, 24)};
  }
`;

export function JobRefChip({ jobId, label }: { jobId: string; label: string }) {
  return (
    <JobRefChipButton
      type="button"
      {...panelLink({ mode: "job-detail", jobId })}
      title={label}
    >
      {label}
    </JobRefChipButton>
  );
}

// Inline chip for a `<focus-ref/>` token — clicking opens that destination in
// the right panel (view-only, like JobRefChip; never touches focus). Label is
// captured at emit time so it survives a rename / delete, and a click on an
// entity that's gone leaves the panel where it was.
//
// This is the doorway BACK to a surface the user has navigated away from, which
// is why the discovery list — reachable no other way, since it hangs off no
// entity and lives in no menu — announces itself with one. The role search's
// board is the same, and more so: it's built while the user is elsewhere, and
// the link in its note is how they first get to it.
type FocusRefChipProps = { label: string } & (
  | { refKind: "company" | "job" | "opportunity"; id: string }
  | { refKind: "discovery" | "job_search" }
);

export function FocusRefChip(props: FocusRefChipProps) {
  const { label } = props;
  return (
    <JobRefChipButton
      type="button"
      {...panelLink(focusRefTarget(props))}
      title={label}
    >
      {label}
    </JobRefChipButton>
  );
}

function focusRefTarget(props: FocusRefChipProps): PanelTarget {
  switch (props.refKind) {
    case "discovery":
      return { mode: "discovery" };
    case "job_search":
      return { mode: "shortlist-board", scope: SEARCH_SCOPE };
    case "company":
      return { mode: "company-context", companyId: props.id };
    case "job":
      return { mode: "job-detail", jobId: props.id };
    case "opportunity":
      return { mode: "opportunity-detail", opportunityId: props.id };
  }
}
