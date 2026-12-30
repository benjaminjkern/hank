import styled from "styled-components";

import type { PanelTarget } from "@/client/panelCache";
import { panelLink } from "@/client/panelLink";
import {
  dueItemPrompt,
  dueRoleLabel,
  reminderSubjectLabel,
  type DueItem,
  type ReminderSubject,
} from "@/shared/dueItems";
import { dayAndTime } from "@/shared/utils/date";

import { ListRow, RowList } from "../shared/ListRow";

import { Group, RowMain, Title } from "./sharedStyles";

// What has a date on it, one row each, at the top of Now: reminders, meetings
// within the day, and interviews to talk through. A row opens what it's about.

const SubLine = styled.div`
  margin-top: 1px;
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
`;

const When = styled.div`
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: ${({ theme }) => theme.colors.textMuted};
  white-space: nowrap;
`;

// A reminder about nothing in particular has no page to open.
const PlainRow = styled(ListRow).attrs({ as: "div" })`
  cursor: default;

  &:hover {
    background: transparent;
  }
`;

export function DueCard({ items }: { items: DueItem[] }) {
  return (
    <Group>
      <RowList>
        {items.map((item) => (
          <DueRow key={rowKey(item)} item={item} />
        ))}
      </RowList>
    </Group>
  );
}

function DueRow({ item }: { item: DueItem }) {
  const { title, subLine } = rowText(item);
  const target = rowTarget(item);
  const content = (
    <>
      <RowMain>
        <Title>{title}</Title>
        {subLine && <SubLine>{subLine}</SubLine>}
      </RowMain>
      <When>{dayAndTime(item.at)}</When>
    </>
  );
  return target ? (
    <ListRow {...panelLink(target)}>{content}</ListRow>
  ) : (
    <PlainRow>{content}</PlainRow>
  );
}

function rowKey(item: DueItem): string {
  switch (item.kind) {
    case "reminder":
      return `reminder:${item.reminderId}`;
    case "next_step":
      return `next_step:${item.lead.opportunityId}`;
    case "interview":
    case "debrief":
      return `interview:${item.role.jobId}`;
  }
}

function rowText(item: DueItem): { title: string; subLine: string | null } {
  switch (item.kind) {
    case "reminder":
      return {
        title: item.note,
        subLine: item.about ? reminderSubjectLabel(item.about) : null,
      };
    case "next_step":
      return { title: item.lead.label, subLine: dueItemPrompt(item) };
    case "interview":
    case "debrief":
      return { title: dueRoleLabel(item.role), subLine: dueItemPrompt(item) };
  }
}

function rowTarget(item: DueItem): PanelTarget | null {
  switch (item.kind) {
    case "reminder":
      return item.about ? subjectTarget(item.about) : null;
    case "next_step":
      return leadTarget(item.lead.opportunityId);
    case "interview":
    case "debrief":
      return { mode: "job-detail", jobId: item.role.jobId };
  }
}

function subjectTarget(about: ReminderSubject): PanelTarget {
  switch (about.kind) {
    case "company":
      return { mode: "company-context", companyId: about.company.companyId };
    case "role":
      return { mode: "job-detail", jobId: about.role.jobId };
    case "lead":
      return leadTarget(about.lead.opportunityId);
  }
}

function leadTarget(opportunityId: string): PanelTarget {
  return { mode: "opportunity-detail", opportunityId };
}
