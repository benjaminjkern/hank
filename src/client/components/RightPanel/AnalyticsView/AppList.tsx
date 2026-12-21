"use client";

import styled from "styled-components";

import { eased } from "@/client/components/ui/interaction";
import { StatusPill } from "@/client/components/ui/Pill";
import { panelLink } from "@/client/panelLink";
import { statusLabel } from "@/shared/statusColors";
import type { Application } from "@/shared/views/analytics";

import { ShowMoreToggle } from "../shared/ShowMoreToggle";
import { useExpandable } from "../shared/useExpandable";

export function AppList({
  apps,
  minHeight,
}: {
  apps: Application[];
  minHeight: number;
}) {
  const appList = useExpandable(apps, 10);
  return (
    <AppRows style={{ minHeight }}>
      {apps.length === 0 ? (
        <SubHint>No applications in this category.</SubHint>
      ) : (
        <>
          {appList.visible.map((a) => (
            <AppRow
              key={a.jobInteractionId}
              {...panelLink({ mode: "job-detail", jobId: a.jobId })}
            >
              <AppMain>
                <AppTitle>{a.title}</AppTitle>
                {a.company &&
                  (a.companyId ? (
                    <CompanyInRow companyId={a.companyId}>
                      {a.company}
                    </CompanyInRow>
                  ) : (
                    <AppCompanyText>{a.company}</AppCompanyText>
                  ))}
              </AppMain>
              <StatusPill $status={a.status}>
                {statusLabel(a.status)}
              </StatusPill>
            </AppRow>
          ))}
          <ShowMoreToggle expandable={appList} topBorder />
        </>
      )}
    </AppRows>
  );
}

// The company named on a role's row: its own link, so its click stops at the
// company rather than also opening the role.
function CompanyInRow({
  companyId,
  children,
}: {
  companyId: string;
  children: string;
}) {
  const link = panelLink({ mode: "company-context", companyId });
  return (
    <AppCompany
      type="button"
      {...link}
      onClick={(e) => {
        e.stopPropagation();
        link.onClick();
      }}
    >
      {children}
    </AppCompany>
  );
}

const SubHint = styled.div`
  font-size: 12px;
  font-style: italic;
  color: ${({ theme }) => theme.colors.textSubtle};
  padding: ${({ theme }) => `${theme.space.xs} 0`};
`;

const AppRows = styled.div`
  display: flex;
  flex-direction: column;
`;

const AppRow = styled.div`
  display: grid;
  grid-template-columns: 1fr auto;
  gap: ${({ theme }) => theme.space.md};
  align-items: center;
  padding: 8px 10px;
  margin: 0 -10px;
  border-radius: ${({ theme }) => theme.radius.md};
  cursor: pointer;
  ${eased}
  &:hover {
    background: ${({ theme }) => theme.colors.bgHover};
  }
`;

const AppMain = styled.div`
  min-width: 0;
`;

const AppTitle = styled.div`
  font-size: 13px;
  color: ${({ theme }) => theme.colors.text};
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

const AppCompany = styled.button`
  background: none;
  border: none;
  padding: 0;
  font: inherit;
  font-size: 12px;
  color: ${({ theme }) => theme.colors.accent};
  cursor: pointer;
  &:hover {
    text-decoration: underline;
  }
`;

const AppCompanyText = styled.span`
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
`;
