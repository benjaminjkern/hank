"use client";

import styled from "styled-components";

import { eased } from "@/client/components/ui/interaction";
import { StatusPill } from "@/client/components/ui/Pill";
import { statusLabel } from "@/shared/statusColors";
import type { Application } from "@/shared/views/analytics";

import { ShowMoreToggle } from "../shared/ShowMoreToggle";
import { useExpandable } from "../shared/useExpandable";

export function AppList({
  apps,
  minHeight,
  onPickJob,
  onPickCompany,
}: {
  apps: Application[];
  minHeight: number;
  onPickJob: (jobId: string) => void;
  onPickCompany: (companyId: string) => void;
}) {
  const appList = useExpandable(apps, 10);
  return (
    <AppRows style={{ minHeight }}>
      {apps.length === 0 ? (
        <SubHint>No applications in this category.</SubHint>
      ) : (
        <>
          {appList.visible.map((a) => (
            <AppRow key={a.jobInteractionId} onClick={() => onPickJob(a.jobId)}>
              <AppMain>
                <AppTitle>{a.title}</AppTitle>
                {a.company &&
                  (a.companyId ? (
                    <AppCompany
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPickCompany(a.companyId!);
                      }}
                    >
                      {a.company}
                    </AppCompany>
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
