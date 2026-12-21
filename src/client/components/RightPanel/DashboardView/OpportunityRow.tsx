import styled from "styled-components";

import type { DashboardOpportunity } from "@/client/chatStore";
import { eased } from "@/client/components/ui/interaction";
import { StatusPill } from "@/client/components/ui/Pill";
import { panelLink } from "@/client/panelLink";
import {
  appliedTierBadge,
  closedActionLabel,
  statusLabel,
} from "@/shared/statusColors";
import { fullDateTime, relativeTime } from "@/shared/utils/date";
import { nowMs } from "@/shared/utils/now";

import { ListRow, RowList } from "../shared/ListRow";
import { ShowMoreToggle } from "../shared/ShowMoreToggle";
import { useExpandable } from "../shared/useExpandable";

import {
  DASHBOARD_PREVIEW_COUNT,
  EmptyRow,
  Group,
  GroupCount,
  RowMain,
} from "./sharedStyles";

// Opportunity group header: lead label on top, contact attribution + next-step
// timing on a sub-line. Mirrors the Company GroupHeader shape so the user's
// eye reads both sections the same way.
const OppGroupHeader = styled.button`
  width: 100%;
  padding: ${({ theme }) => `${theme.space.md} ${theme.space.lg}`};
  display: grid;
  grid-template-columns: 1fr auto;
  grid-template-rows: auto auto;
  column-gap: ${({ theme }) => theme.space.sm};
  row-gap: 2px;
  align-items: center;
  border-bottom: 1px solid ${({ theme }) => theme.colors.border};
  background: transparent;
  text-align: left;
  cursor: pointer;
  ${eased}
  &:hover {
    background: ${({ theme }) => theme.colors.bgHover};
  }
`;

// Top row of the opportunity header: label + status pill inline, mirroring
// the company header (logo + name + status). min-width: 0 keeps a long label
// from shoving the pill out.
const OppGroupLabelRow = styled.div`
  grid-row: 1;
  grid-column: 1;
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
  min-width: 0;
`;

const OppGroupLabel = styled.div`
  font-size: 14px;
  font-weight: 600;
  color: ${({ theme }) => theme.colors.text};
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

const OppGroupMeta = styled.div`
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
  grid-row: 2;
  grid-column: 1;
`;

// "N in pipeline" count in the top-right of the opportunity header, spanning
// both rows so it sits centered like the company header's count.
const OppGroupCount = styled(GroupCount)`
  grid-row: 1 / span 2;
  grid-column: 2;
  align-self: center;
`;

const RoleTitle = styled.div`
  color: ${({ theme }) => theme.colors.text};
`;

const RoleSubLine = styled.div`
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
  margin-top: 1px;
`;

const RolePills = styled.div`
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.xs};
`;

export function OpportunityRow({
  opportunity,
}: {
  opportunity: DashboardOpportunity;
}) {
  const metaParts: string[] = [];
  if (opportunity.primaryContact) {
    const name = opportunity.primaryContact.name;
    metaParts.push(
      `via ${name}${opportunity.primaryContact.agency ? ` (${opportunity.primaryContact.agency})` : ""}`,
    );
  }
  if (opportunity.nextStepAt) {
    metaParts.push(`next: ${fullDateTime(opportunity.nextStepAt)}`);
  } else if (opportunity.status === "OPEN") {
    metaParts.push("no call scheduled");
  }

  const jobs = opportunity.jobs ?? [];
  const now = nowMs();
  const jobList = useExpandable(jobs, DASHBOARD_PREVIEW_COUNT);

  return (
    <Group>
      <OppGroupHeader
        {...panelLink({
          mode: "opportunity-detail",
          opportunityId: opportunity.opportunityId,
        })}
      >
        <OppGroupLabelRow>
          <OppGroupLabel>{opportunity.label}</OppGroupLabel>
          <StatusPill $status={opportunity.status}>
            {statusLabel(opportunity.status)}
          </StatusPill>
        </OppGroupLabelRow>
        {metaParts.length > 0 && (
          <OppGroupMeta>{metaParts.join(" · ")}</OppGroupMeta>
        )}
        {jobs.length > 0 && (
          <OppGroupCount>{jobs.length} in pipeline</OppGroupCount>
        )}
      </OppGroupHeader>
      {jobs.length === 0 ? (
        <EmptyRow>no roles pitched yet</EmptyRow>
      ) : (
        <>
          <RowList>
            {jobList.visible.map((j) => {
              const muted = j.status === "CLOSED" || j.status === "REJECTED";
              const timingCaption =
                j.status === "APPLIED" && j.appliedAt
                  ? `Applied ${relativeTime(j.appliedAt)}`
                  : j.closedAt
                    ? `${closedActionLabel(j.status, null)} ${relativeTime(j.closedAt)}`
                    : null;
              const subParts = [
                j.companyDisplayName ? `@ ${j.companyDisplayName}` : null,
                timingCaption,
              ].filter(Boolean);
              return (
                <ListRow
                  key={j.jobInteractionId}
                  $muted={muted}
                  {...panelLink({ mode: "job-detail", jobId: j.jobId })}
                >
                  <RowMain>
                    <RoleTitle>{j.title}</RoleTitle>
                    {subParts.length > 0 && (
                      <RoleSubLine>{subParts.join(" · ")}</RoleSubLine>
                    )}
                  </RowMain>
                  <RolePills>
                    <StatusPill
                      $status={j.status}
                      $appliedAt={j.appliedAt}
                      $now={now}
                    >
                      {statusLabel(j.status)}
                      {appliedTierBadge(j.appliedAt, now)}
                    </StatusPill>
                  </RolePills>
                </ListRow>
              );
            })}
          </RowList>
          <ShowMoreToggle expandable={jobList} />
        </>
      )}
    </Group>
  );
}
