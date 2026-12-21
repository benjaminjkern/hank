"use client";

import styled from "styled-components";

import { Button } from "@/client/components/ui/Button";
import { Card } from "@/client/components/ui/Card";
import { eased } from "@/client/components/ui/interaction";
import { MarkdownProse } from "@/client/components/ui/MarkdownProse";
import { StatusPill } from "@/client/components/ui/Pill";
import { SectionLabel } from "@/client/components/ui/SectionLabel";
import { panelLink } from "@/client/panelLink";
import { statusLabel } from "@/shared/statusColors";
import type { DocumentArtifact } from "@/shared/views/documents";
import type { FocusedJobView } from "@/shared/views/getFocusedJob";

import {
  ReuseSwitch,
  buildShortAnswersReuse,
  effectiveReuse,
  patchJobInteraction,
} from "../shared/applicationArtifacts";
import { Caret } from "../shared/Caret";

import { artifactCountMeta, reuseMeta } from "./artifactMeta";
import { EmptyHint } from "./styles";

// One job's drafted artifacts, collapsible. This page is a REUSE LIBRARY, not a
// second editor: its question is "which of these may Hank draw on next time",
// and the reuse switch is the only control that answers it. Text is read-only —
// a piece of writing belongs to the application it was written for, and that
// page (Open application →) is where it's changed or removed.
export function JobArtifactBlock({
  artifact,
  readOnly,
  expanded,
  onToggle,
  onCanonical,
  onOptimistic,
}: {
  artifact: DocumentArtifact;
  readOnly: boolean;
  expanded: boolean;
  onToggle: () => void;
  onCanonical: (jobId: string, fresh: FocusedJobView) => void;
  onOptimistic: (jobId: string, patch: Partial<DocumentArtifact>) => void;
}) {
  async function toggleCover(next: boolean) {
    onOptimistic(artifact.jobId, { coverLetterReuse: next });
    try {
      const fresh = await patchJobInteraction(artifact.jobId, {
        coverLetterReuse: next,
      });
      if (fresh) onCanonical(artifact.jobId, fresh);
    } catch {
      /* optimistic value stays; a reload reconciles */
    }
  }

  async function toggleAnswer(i: number, next: boolean) {
    const arr = buildShortAnswersReuse(
      artifact.shortAnswersReuse,
      artifact.shortAnswers?.length ?? 0,
      i,
      next,
    );
    onOptimistic(artifact.jobId, { shortAnswersReuse: arr });
    try {
      const fresh = await patchJobInteraction(artifact.jobId, {
        shortAnswersReuse: arr,
      });
      if (fresh) onCanonical(artifact.jobId, fresh);
    } catch {
      /* optimistic value stays; a reload reconciles */
    }
  }

  const hasCover =
    artifact.coverLetter !== null && artifact.coverLetter.trim().length > 0;
  const reuseLabel = reuseMeta(artifact);

  return (
    <JobBlock>
      <JobHeader type="button" onClick={onToggle} aria-expanded={expanded}>
        <Caret open={expanded} />
        <JobHeadMain>
          <JobTitle>{artifact.jobTitle}</JobTitle>
          <JobCo>{artifact.companyName}</JobCo>
        </JobHeadMain>
        <JobHeadRight>
          <CountMeta>{artifactCountMeta(artifact)}</CountMeta>
          {reuseLabel && (
            <ReuseMeta $on={reuseLabel !== "not reused"}>
              {reuseLabel}
            </ReuseMeta>
          )}
          <StatusPill $status={artifact.status}>
            {statusLabel(artifact.status)}
          </StatusPill>
        </JobHeadRight>
      </JobHeader>

      {expanded && (
        <JobBody>
          <OpenJobRow>
            <Button
              $variant="text"
              $size="xs"
              {...panelLink({ mode: "application", jobId: artifact.jobId })}
            >
              Open application to edit →
            </Button>
          </OpenJobRow>

          {hasCover && (
            <ArtifactSub>
              <SubHead>
                <SubLabel>Cover letter</SubLabel>
                {!readOnly && (
                  <SubControls>
                    <ReuseSwitch
                      on={effectiveReuse(artifact.coverLetterReuse)}
                      onChange={(n) => void toggleCover(n)}
                    />
                  </SubControls>
                )}
              </SubHead>
              <ArtifactText markdown={artifact.coverLetter ?? ""} />
            </ArtifactSub>
          )}

          {artifact.shortAnswers?.map((qa, i) => {
            return (
              <ArtifactSub key={i}>
                <SubHead>
                  <SubQuestion>
                    {qa.question.trim() || `Question ${i + 1}`}
                  </SubQuestion>
                  {!readOnly && (
                    <SubControls>
                      <ReuseSwitch
                        on={effectiveReuse(artifact.shortAnswersReuse?.[i])}
                        onChange={(n) => void toggleAnswer(i, n)}
                      />
                    </SubControls>
                  )}
                </SubHead>
                {qa.answer.trim() ? (
                  <ArtifactText markdown={qa.answer} />
                ) : (
                  <EmptyHint>No answer yet.</EmptyHint>
                )}
              </ArtifactSub>
            );
          })}

          {!hasCover && (artifact.shortAnswers?.length ?? 0) === 0 && (
            <EmptyHint>Nothing drafted for this job yet.</EmptyHint>
          )}
        </JobBody>
      )}
    </JobBlock>
  );
}

const JobBlock = styled(Card)`
  & + & {
    margin-top: ${({ theme }) => theme.space.sm};
  }
`;

// Collapsed header: chevron + job title (subtitle) + company, with a status
// pill and a short "what's inside" count. Click to expand the artifacts below.
const JobHeader = styled.button`
  width: 100%;
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
  padding: ${({ theme }) => `${theme.space.md} ${theme.space.lg}`};
  background: transparent;
  border: none;
  cursor: pointer;
  text-align: left;
  ${eased}
  &:hover {
    background: ${({ theme }) => theme.colors.bgHover};
  }
`;

const JobHeadMain = styled.div`
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
`;

const JobTitle = styled.div`
  font-size: 14px;
  font-weight: 600;
  color: ${({ theme }) => theme.colors.text};
  min-width: 0;
  word-break: break-word;
`;

const JobCo = styled.div`
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
`;

const JobHeadRight = styled.div`
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
  flex-shrink: 0;
`;

const CountMeta = styled.span`
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: ${({ theme }) => theme.colors.textSubtle};
  white-space: nowrap;
`;

// The one thing this page decides, said on the collapsed row.
const ReuseMeta = styled(CountMeta)<{ $on: boolean }>`
  color: ${({ theme, $on }) =>
    $on ? theme.colors.accent : theme.colors.textSubtle};
`;

const JobBody = styled.div`
  border-top: 1px solid ${({ theme }) => theme.colors.border};
  padding: ${({ theme }) => `${theme.space.md} ${theme.space.lg} ${theme.space.lg}`};
`;

const OpenJobRow = styled.div`
  display: flex;
  justify-content: flex-end;
  margin-bottom: ${({ theme }) => theme.space.sm};
`;

const ArtifactSub = styled.div`
  margin-top: ${({ theme }) => theme.space.md};
  padding-top: ${({ theme }) => theme.space.md};
  border-top: 1px solid ${({ theme }) => theme.colors.border};
  &:first-of-type {
    margin-top: 0;
    padding-top: 0;
    border-top: none;
  }
`;

// The same 13px the raw text was shown at; the prose rules scale from it.
const ArtifactText = styled(MarkdownProse)`
  font-size: 13px;
  line-height: 1.55;
`;

const SubHead = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: ${({ theme }) => theme.space.sm};
  margin-bottom: ${({ theme }) => theme.space.xs};
`;

const SubLabel = styled(SectionLabel)`
  min-width: 0;
`;

const SubQuestion = styled.div`
  font-size: 12px;
  font-weight: 600;
  color: ${({ theme }) => theme.colors.text};
  min-width: 0;
  word-break: break-word;
`;

const SubControls = styled.div`
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
  flex-shrink: 0;
`;
