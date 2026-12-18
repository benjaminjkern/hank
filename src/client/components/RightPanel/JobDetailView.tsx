"use client";

import { useState } from "react";
import styled from "styled-components";

import { useChatStore } from "@/client/chatStore";
import { Button, ButtonLink } from "@/client/components/ui/Button";
import { Card } from "@/client/components/ui/Card";
import { eased } from "@/client/components/ui/interaction";
import { Pill, StatusPill } from "@/client/components/ui/Pill";
import { SectionLabel } from "@/client/components/ui/SectionLabel";
import type {
  ApplicationQuestion,
  ApplicationQuestionsEnvelope,
} from "@/shared/applicationQuestions";
import { formatJobRefToken } from "@/shared/jobRefToken";
import {
  closedActionLabel,
  appliedTierBadge,
  statusLabel,
} from "@/shared/statusColors";
import { relativeTime } from "@/shared/utils/date";
import { nowMs } from "@/shared/utils/now";
import type { FocusedJobView } from "@/shared/views/getFocusedJob";

import { Section, SectionHeader } from "./shared/applicationArtifacts";
import { CompanyLogoChip } from "./shared/CompanyLogoChip";
import {
  RecentActivity,
  type RecentActivityItem,
} from "./shared/RecentActivity";
import {
  StanceMarks,
  STANCE_OF_VERDICT,
  type StanceValue,
} from "./shared/StanceMarks";
import { useExpandable } from "./shared/useExpandable";

const Header = styled.div`
  padding: ${({ theme }) => `${theme.space.lg} ${theme.space.xl}`};
  border-bottom: 1px solid ${({ theme }) => theme.colors.border};
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.sm};
`;

const TopRow = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: ${({ theme }) => theme.space.md};
`;

// Stacks the title, optional lead back-link, and company line. Uses the same
// vertical gap as the parent Header's gap so the spacing between title and
// company line matches the spacing between company line and the meta row
// (location · comp · employment type) below.
const HeaderMain = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  min-width: 0;
  gap: ${({ theme }) => theme.space.sm};
`;

const Title = styled.h2`
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.01em;
  line-height: 1.3;
  color: ${({ theme }) => theme.colors.text};
  margin: 0;
`;

// Back-link chip above the company line, styled like a breadcrumb crumb (mono
// font, subtle color) so it reads as navigation rather than a pill. Two of them
// can show: the lead this role was pitched through, and the open shortlist round
// it belongs to. Both answer "where did I come from / where do I go back to"
// without a trip through the dashboard.
const BackLink = styled.button`
  display: inline-flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.xs};
  background: transparent;
  padding: 3px 8px;
  margin-left: -8px;
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
  border-radius: 999px;
  cursor: pointer;
  text-align: left;
  ${eased}

  &:hover {
    color: ${({ theme }) => theme.colors.text};
    background: ${({ theme }) => theme.colors.bgHover};
  }
`;

// The three marks under the header while a shortlist round is open here. Set
// apart from the meta line by a rule rather than a card, so it reads as part of
// the header rather than as another section of the page.
const StanceBar = styled.div`
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
  margin-top: ${({ theme }) => theme.space.sm};
  padding-top: ${({ theme }) => theme.space.sm};
  border-top: 1px solid ${({ theme }) => theme.colors.border};
`;

const StanceLabel = styled.span`
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
`;

const CompanyLine = styled.div`
  font-size: 13px;
  color: ${({ theme }) => theme.colors.textMuted};
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
`;

// Clickable variant of CompanyLine. Renders when the job is linked to a real
// Company (job.company != null) so the user can drill into the company page
// from the job header. Negative left margin offsets the padding so the
// content sits flush with the title above.
const CompanyLineButton = styled.button.attrs({ type: "button" })`
  font-size: 13px;
  color: ${({ theme }) => theme.colors.textMuted};
  display: inline-flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
  background: transparent;
  padding: 3px 10px 3px 4px;
  margin-left: -4px;
  border-radius: 999px;
  cursor: pointer;
  text-align: left;
  ${eased}

  &:hover {
    color: ${({ theme }) => theme.colors.text};
    background: ${({ theme }) => theme.colors.bgHover};
  }
`;

// Bullet-separated metadata line under the company name: location ·
// compensation · employment type · department. Only renders fields the
// scraper actually pulled (all four are nullable). The separator dots
// match the company-page header treatment.
const MetaLine = styled.div`
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
  display: flex;
  flex-wrap: wrap;
  gap: ${({ theme }) => theme.space.sm};
  align-items: baseline;
`;

const MetaDot = styled.span`
  color: ${({ theme }) => theme.colors.textSubtle};
`;

// Skip banner under the header — mirrors CompanyContextView's CloseBanner
// pattern. Only renders when the JobInteraction is CLOSED. Shows the
// reason (NOT_A_MATCH / OUTRANKED / etc.) and the freeform closeNote.
const CloseBanner = styled.div`
  padding: ${({ theme }) => `${theme.space.sm} ${theme.space.xl}`};
  border-bottom: 1px solid ${({ theme }) => theme.colors.border};
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
  display: flex;
  flex-wrap: wrap;
  gap: ${({ theme }) => theme.space.sm};
  align-items: baseline;
`;

const CloseNoteText = styled.span`
  color: ${({ theme }) => theme.colors.text};
`;

// Small caption under the status pill that says "via recruiter" / "via
// referral" when applyChannel is set to RECRUITER or REFERRAL. DIRECT is
// the implicit default — no caption needed (it'd just be visual noise on
// every applied row).
const ChannelCaption = styled.span`
  font-size: 11px;
  color: ${({ theme }) => theme.colors.textSubtle};
  margin-top: 2px;
`;

const StatusBlock = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  flex-shrink: 0;
`;

const Actions = styled.div`
  display: flex;
  gap: ${({ theme }) => theme.space.sm};
  padding: ${({ theme }) => `${theme.space.lg} ${theme.space.xl}`};
  border-bottom: 1px solid ${({ theme }) => theme.colors.border};
`;

// The two page actions share the row evenly.
const ActionButton = styled(Button)`
  flex: 1;
`;

const ActionLink = styled(ButtonLink)`
  flex: 1;
`;

const QuestionRow = styled.div`
  display: flex;
  align-items: baseline;
  gap: ${({ theme }) => theme.space.sm};
  font-size: 13px;
  padding: 5px 0;
  color: ${({ theme }) => theme.colors.text};
`;

const Placeholder = styled.div`
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textSubtle};
  font-style: italic;
`;

const ClampedDescription = styled.div<{ $expanded: boolean }>`
  font-size: 13px;
  color: ${({ theme }) => theme.colors.text};
  line-height: 1.55;
  white-space: pre-wrap;
  ${({ $expanded }) =>
    $expanded
      ? `
    max-height: 480px;
    overflow-y: auto;
  `
      : `
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  `}
`;

// Statuses for which the "I submitted" button is locked. CLOSED isn't here on
// purpose — if the user changes their mind after a skip they can still mark it
// applied.
const TERMINAL = new Set([
  "APPLIED",
  "RESPONDED",
  "INTERVIEW_SCHEDULED",
  "INTERVIEW_DEBRIEF",
  "OFFERED",
  "REJECTED",
]);

export function JobDetailView({ job }: { job: NonNullable<FocusedJobView> }) {
  const send = useChatStore((s) => s.send);
  const streaming = useChatStore((s) => s.streaming);
  const viewOpportunity = useChatStore((s) => s.viewOpportunity);
  const viewCompany = useChatStore((s) => s.viewCompany);
  const viewShortlistBoard = useChatStore((s) => s.viewShortlistBoard);
  const editShortlistBoard = useChatStore((s) => s.editShortlistBoard);
  const readOnly = useChatStore((s) => s.impersonateSessionId !== null);
  const submitted = TERMINAL.has(job.jobInteraction.status);
  const [marking, setMarking] = useState(false);

  const companyLabel =
    job.company?.name ?? job.companyNameFallback ?? "(no company yet)";
  const lead = job.jobInteraction.opportunity;

  // Same write the board row makes, so a mark from either surface is the same
  // proposal and neither can drift into its own semantics.
  async function mark(next: StanceValue) {
    if (marking || !job.company) return;
    setMarking(true);
    try {
      await editShortlistBoard(job.company.id, job.id, next);
    } finally {
      setMarking(false);
    }
  }

  function markSubmitted() {
    if (streaming || submitted) return;
    const ref = formatJobRefToken(job.id, `${job.title} @ ${companyLabel}`);
    void send(`I submitted ✓ ${ref}`);
  }

  const metaParts = [
    job.location,
    job.compensation,
    job.employmentType,
    job.department,
  ].filter((v): v is string => Boolean(v && v.trim().length > 0));

  return (
    <Card>
      <Header>
        <TopRow>
          <HeaderMain>
            <Title>{job.title}</Title>
            {lead && (
              <BackLink onClick={() => void viewOpportunity(lead.id)}>
                ← Pitched via {lead.label}
              </BackLink>
            )}
            {job.board && job.company && (
              <BackLink
                onClick={() => void viewShortlistBoard(job.company!.id)}
              >
                ← Back to the {job.company.name} shortlist
              </BackLink>
            )}
            {job.company ? (
              <CompanyLineButton
                onClick={() => void viewCompany(job.company!.id)}
                aria-label={`View ${job.company.name}`}
              >
                <CompanyLogoChip
                  logoUrl={job.company.logoUrl}
                  name={job.company.name}
                  size={18}
                />
                {companyLabel}
              </CompanyLineButton>
            ) : (
              <CompanyLine>{companyLabel}</CompanyLine>
            )}
          </HeaderMain>
          <StatusBlock>
            <StatusPill
              $status={job.jobInteraction.status}
              $appliedAt={job.jobInteraction.appliedAt}
              $now={nowMs()}
            >
              {statusLabel(job.jobInteraction.status)}
              {appliedTierBadge(job.jobInteraction.appliedAt, nowMs())}
            </StatusPill>
            {job.jobInteraction.status === "APPLIED" &&
              job.jobInteraction.appliedAt && (
                <ChannelCaption>
                  applied {relativeTime(job.jobInteraction.appliedAt)}
                </ChannelCaption>
              )}
            {job.jobInteraction.closedAt && (
              <ChannelCaption>
                {closedActionLabel(
                  job.jobInteraction.status,
                  job.jobInteraction.closeReason,
                ).toLowerCase()}{" "}
                {relativeTime(job.jobInteraction.closedAt)}
              </ChannelCaption>
            )}
            {job.jobInteraction.applyChannel === "RECRUITER" && (
              <ChannelCaption>via recruiter</ChannelCaption>
            )}
            {job.jobInteraction.applyChannel === "REFERRAL" && (
              <ChannelCaption>via referral</ChannelCaption>
            )}
          </StatusBlock>
        </TopRow>
        {metaParts.length > 0 && (
          <MetaLine>
            {metaParts.map((p, i) => (
              <span key={i}>
                {i > 0 && <MetaDot>· </MetaDot>}
                {p}
              </span>
            ))}
          </MetaLine>
        )}
        {job.board?.markable && job.company && !readOnly && (
          <StanceBar>
            <StanceLabel>Your call</StanceLabel>
            <StanceMarks
              stance={
                job.board.verdict
                  ? (STANCE_OF_VERDICT[job.board.verdict] ?? null)
                  : null
              }
              onMark={(next) => void mark(next)}
              disabled={marking}
              filtered={job.board.filtered}
              label={`Your call on ${job.title}`}
            />
            {marking && <ChannelCaption>saving…</ChannelCaption>}
          </StanceBar>
        )}
      </Header>
      {job.jobInteraction.status === "CLOSED" && (
        <CloseBanner>
          <Pill $tone="danger">
            {statusLabel(job.jobInteraction.closeReason ?? "OTHER")}
          </Pill>
          {job.jobInteraction.closeNote && (
            <CloseNoteText>{job.jobInteraction.closeNote}</CloseNoteText>
          )}
        </CloseBanner>
      )}

      <Actions>
        {job.sourceUrl ? (
          <ActionLink
            $size="lg"
            href={job.sourceUrl}
            target="_blank"
            rel="noreferrer"
          >
            Open posting →
          </ActionLink>
        ) : null}
        <ActionButton
          $variant={submitted ? "secondary" : "primary"}
          $size="lg"
          onClick={markSubmitted}
          disabled={streaming || submitted || readOnly}
        >
          {submitted ? "Submitted ✓" : "I submitted"}
        </ActionButton>
      </Actions>

      {job.description && job.description.trim().length > 0 && (
        <DescriptionSection key={`desc-${job.id}`} text={job.description} />
      )}

      <ApplicationQuestionsPanel
        key={`appq-${job.id}`}
        envelope={job.applicationQuestions}
      />

      {/* Per-job editing state — key={job.id} resets local state on focus
          change so a half-typed entry doesn't leak to the next job. */}
      <ApplicationBody key={`body-${job.id}`} job={job} />

      <Section>
        <RecentActivity
          items={job.jobInteraction.events.map((e): RecentActivityItem => ({
            id: e.id,
            type: e.type,
            occurredAt: e.occurredAt,
            notes: e.notes,
            context: null,
          }))}
        />
      </Section>
    </Card>
  );
}

function DescriptionSection({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <Section>
      <SectionHeader>
        <SectionLabel>Description</SectionLabel>
        <Button
          $variant="text"
          $size="xs"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Show less" : "Show more"}
        </Button>
      </SectionHeader>
      <ClampedDescription $expanded={expanded}>{text}</ClampedDescription>
    </Section>
  );
}

// The application's presence on the job page: what state it's in and a way in.
// The writing itself lives on the application page, which has room for it.
function ApplicationBody({ job }: { job: NonNullable<FocusedJobView> }) {
  const viewApplication = useChatStore((s) => s.viewApplication);

  const hasCoverLetter =
    (job.jobInteraction.coverLetter ?? "").trim().length > 0;
  const answerCount = (job.jobInteraction.shortAnswers ?? []).filter((a) =>
    a.answer.trim(),
  ).length;
  const written = (hasCoverLetter ? 1 : 0) + answerCount;
  const asks =
    job.applicationQuestions?.status === "ok"
      ? job.applicationQuestions.questions.length +
        (job.applicationQuestions.coverLetter ? 1 : 0)
      : null;

  const summary =
    written > 0
      ? `${written} of ${asks ?? written} written`
      : asks === null
        ? "Not read yet"
        : asks === 0
          ? "Nothing to write — standard fields only"
          : `${asks} to write`;

  return (
    <Section>
      <SectionHeader>
        <SectionLabel>Application</SectionLabel>
        <Button
          $variant="text"
          $size="xs"
          onClick={() => void viewApplication(job.id)}
        >
          Open application →
        </Button>
      </SectionHeader>
      <ApplicationSummary>{summary}</ApplicationSummary>
    </Section>
  );
}

const ApplicationSummary = styled.div`
  font-size: 13px;
  color: ${({ theme }) => theme.colors.textMuted};
`;

// Number of questions visible when the section is collapsed. Mirrors the
// "2 lines" preview the description section uses — a short hint of what's
// inside without dominating the page on long forms.
const QUESTIONS_PREVIEW = 2;

function ApplicationQuestionsPanel({
  envelope,
}: {
  envelope: ApplicationQuestionsEnvelope | null;
}) {
  // Collapsed by default — mirrors DescriptionSection's preview-then-expand
  // pattern. Toggle is only rendered when there's more than the preview to
  // show.
  const questions = envelope?.status === "ok" ? envelope.questions : [];
  const { visible, expanded, canCollapse, toggle } = useExpandable(
    questions,
    QUESTIONS_PREVIEW,
  );
  if (!envelope) return null;
  // "empty" means the form has no custom questions (just the standard ATS
  // fields like name/email/resume). Showing an empty section just adds noise
  // — hide it. Other states (ok / unsupported / error) carry information
  // worth surfacing.
  if (envelope.status === "empty") return null;

  if (envelope.status === "ok") {
    const total = envelope.questions.length;
    return (
      <Section>
        <SectionHeader>
          <SectionLabel>Application form · {total}</SectionLabel>
          {canCollapse && (
            <Button $variant="text" $size="xs" onClick={toggle}>
              {expanded ? "Show less" : "Show more"}
            </Button>
          )}
        </SectionHeader>
        <div>
          {visible.map((q, i) => (
            <ApplicationQuestionRow key={i} q={q} />
          ))}
        </div>
      </Section>
    );
  }

  return (
    <Section>
      <SectionHeader>
        <SectionLabel>Application form</SectionLabel>
      </SectionHeader>
      {envelope.status === "unsupported" && (
        <Placeholder>
          Questions aren&apos;t scraped for this ATS — ask Hank or check the
          apply page.
        </Placeholder>
      )}
      {envelope.status === "error" && (
        <Placeholder>Question fetch failed: {envelope.error}</Placeholder>
      )}
    </Section>
  );
}

function ApplicationQuestionRow({ q }: { q: ApplicationQuestion }) {
  return (
    <QuestionRow>
      <span>“{q.question}”</span>
      {q.required && <Pill $tone="danger">required</Pill>}
      {q.type && <Pill>{q.type}</Pill>}
      {q.source === "user" && <Pill $tone="accent">added manually</Pill>}
    </QuestionRow>
  );
}
