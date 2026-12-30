"use client";

// Chat-side rendering for widget *responses* — the user messages produced
// when someone acts on a pipeline widget (skip yes/no, next-company pick,
// shortlist approve, …). Each submission is persisted as a chat message of
// the shape:
//
//   <!--widget-response:{kind, ...submission, _view?:{…}}-->\n[visible label]
//
// Without this component the raw marker renders verbatim in the bubble (the
// "html-comment-looking message" problem). `tryParseWidgetResponse` detects
// the marker and `WidgetResponseCard` dispatches on `kind` (+ `choice`) to a
// bespoke right-aligned card. Display data the submission doesn't already
// carry (company/job names, logos, the shortlist job list) rides in `_view`,
// embedded by buildWidgetSubmissionMessage so the card survives a reload.
//
// Wired in at MessageBubble level because the card
// replaces the whole bubble. When `_view` is missing the dispatcher falls back
// to a clean label chip — the marker still never renders raw.

import styled from "styled-components";

import type { PanelTarget } from "@/client/panelCache";
import { panelLink } from "@/client/panelLink";
import { tint } from "@/shared/theme";
import { asNonEmptyString, isRecord } from "@/shared/utils/guards";

import { CompanyLogoChip } from "../../RightPanel/shared/CompanyLogoChip";

import type { ReactNode } from "react";

const MARKER_RE = /^<!--widget-response:(\{[\s\S]*?\})-->/;

type ParsedWidgetResponse = {
  kind: string;
  obj: Record<string, unknown>;
  view: Record<string, unknown>;
  /** The visible label after the marker, brackets stripped. */
  label: string;
};

export function tryParseWidgetResponse(
  text: string,
): ParsedWidgetResponse | null {
  if (!text.startsWith("<!--widget-response:")) return null;
  const m = MARKER_RE.exec(text);
  if (!m) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(m[1]);
  } catch {
    return null;
  }
  if (!isRecord(obj) || typeof obj.kind !== "string") return null;
  const rawLabel = text.slice(m[0].length).replace(/^\n/, "").trim();
  const label = rawLabel.replace(/^\[/, "").replace(/\]$/, "");
  return {
    kind: obj.kind,
    obj,
    view: isRecord(obj._view) ? obj._view : {},
    label,
  };
}

export function WidgetResponseCard({
  parsed,
}: {
  parsed: ParsedWidgetResponse;
}) {
  const { kind, obj, view, label } = parsed;

  switch (kind) {
    case "confirm_application_submit": {
      const jobId = asNonEmptyString(obj.jobId);
      const jobTitle = asNonEmptyString(view.jobTitle);
      const companyName = asNonEmptyString(view.companyName);
      const subject = [jobTitle, companyName].filter(Boolean).join(" @ ");
      return (
        <Card>
          <Header>
            <Icon $tone="accent">✓</Icon>
            <Title>Submitted application</Title>
          </Header>
          {subject && (
            <Sub>
              {jobId ? <JobLink jobId={jobId} label={subject} /> : subject}
            </Sub>
          )}
        </Card>
      );
    }

    case "next_company_picker": {
      if (obj.choice === "company") {
        const companyId = asNonEmptyString(obj.companyId);
        const name =
          asNonEmptyString(view.name) ?? label.replace(/^Continue with /, "");
        const logoUrl = asNonEmptyString(view.logoUrl);
        return (
          <Chip
            icon={<CompanyLogoChip logoUrl={logoUrl} name={name} size={16} />}
            tone="accent"
            title={`Continuing with ${name}`}
            opens={
              companyId ? { mode: "company-context", companyId } : undefined
            }
          />
        );
      }
      if (obj.choice === "opportunity") {
        const opportunityId = asNonEmptyString(obj.opportunityId);
        const lbl =
          asNonEmptyString(view.label) ?? label.replace(/^Continue with /, "");
        return (
          <Chip
            icon="→"
            tone="accent"
            title={`Continuing with ${lbl}`}
            opens={
              opportunityId
                ? { mode: "opportunity-detail", opportunityId }
                : undefined
            }
          />
        );
      }
      if (obj.choice === "job") {
        const jobId = asNonEmptyString(obj.jobId);
        const title =
          asNonEmptyString(view.title) ?? label.replace(/^Continue with /, "");
        const companyName = asNonEmptyString(view.companyName);
        const logoUrl = asNonEmptyString(view.logoUrl);
        return (
          <Chip
            icon={
              <CompanyLogoChip
                logoUrl={logoUrl}
                name={companyName ?? title}
                size={16}
              />
            }
            tone="accent"
            title={`Continuing with ${title}${companyName ? ` at ${companyName}` : ""}`}
            opens={jobId ? { mode: "job-detail", jobId } : undefined}
          />
        );
      }
      if (obj.choice === "reminder") {
        const note =
          asNonEmptyString(view.note) ??
          label.replace(/^Pick up reminder: /, "");
        return <Chip icon="→" tone="accent" title={note} />;
      }
      if (obj.choice === "find_roles") {
        return <Chip icon="→" tone="accent" title="Finding roles" />;
      }
      return (
        <Chip icon="+" tone="accent" title="Adding companies to watchlist" />
      );
    }

    case "just_added_picker": {
      if (obj.choice === "role") {
        const jobId = asNonEmptyString(obj.jobId);
        const title = asNonEmptyString(view.title) ?? label;
        const companyName = asNonEmptyString(view.companyName);
        return (
          <Chip
            icon={
              <CompanyLogoChip
                logoUrl={asNonEmptyString(view.logoUrl)}
                name={companyName ?? title}
                size={16}
              />
            }
            tone="accent"
            title={`Starting with ${title}${companyName ? ` at ${companyName}` : ""}`}
            opens={jobId ? { mode: "job-detail", jobId } : undefined}
          />
        );
      }
      if (obj.choice === "company") {
        const companyId = asNonEmptyString(obj.companyId);
        const name = asNonEmptyString(view.name) ?? label;
        return (
          <Chip
            icon={
              <CompanyLogoChip
                logoUrl={asNonEmptyString(view.logoUrl)}
                name={name}
                size={16}
              />
            }
            tone="accent"
            title={`Starting with ${name}`}
            opens={
              companyId ? { mode: "company-context", companyId } : undefined
            }
          />
        );
      }
      if (obj.choice === "find_more") {
        return <Chip icon="+" tone="accent" title="Finding more companies" />;
      }
      if (obj.choice === "similar_companies") {
        return (
          <Chip icon="+" tone="accent" title="Finding similar companies" />
        );
      }
      return <Chip title="Done adding" />;
    }

    default:
      return <Chip title={label} />;
  }
}

// ---- shared bits ------------------------------------------------------

function Chip({
  icon,
  title,
  tone = "neutral",
  opens,
}: {
  icon?: ReactNode;
  title: string;
  tone?: Tone;
  // The page a click on the chip opens in the panel.
  opens?: PanelTarget;
}) {
  const content = (
    <>
      {icon != null && <Icon $tone={tone}>{icon}</Icon>}
      <Title>{title}</Title>
    </>
  );
  if (opens) {
    return (
      <Card as="button" type="button" {...panelLink(opens)} $clickable>
        <Header as="div">{content}</Header>
      </Card>
    );
  }
  return (
    <Card>
      <Header as="div">{content}</Header>
    </Card>
  );
}

function JobLink({
  jobId,
  label,
  block,
}: {
  jobId: string;
  label: string;
  block?: boolean;
}) {
  const link = panelLink({ mode: "job-detail", jobId });
  return (
    <LinkText
      type="button"
      $block={block}
      {...link}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        link.onClick();
      }}
    >
      {label}
    </LinkText>
  );
}

// ---- styled ------------------------------------------------------------

type Tone = "accent" | "danger" | "muted" | "neutral";

const Card = styled.div<{ $clickable?: boolean }>`
  align-self: flex-end;
  max-width: 720px;
  width: fit-content;
  min-width: 0;
  /* The user's answer, so it wears the user's bubble. */
  background: ${({ theme }) => tint(theme.colors.accent, 16)};
  border: 1px solid ${({ theme }) => tint(theme.colors.accent, 28)};
  border-radius: ${({ theme }) => theme.radius.lg};
  border-bottom-right-radius: ${({ theme }) => theme.radius.sm};
  transition: background-color ${({ theme }) => theme.motion.fast};
  display: flex;
  flex-direction: column;
  overflow: hidden;
  flex-shrink: 0;
  text-align: left;
  font: inherit;
  color: ${({ theme }) => theme.colors.text};
  ${({ $clickable }) =>
    $clickable ? `appearance: none; cursor: pointer;` : ``}

  ${({ $clickable, theme }) =>
    $clickable
      ? `&:hover { background: ${tint(theme.colors.accent, 24)}; }`
      : ``}
`;

const Header = styled.div<{ $expandable?: boolean }>`
  appearance: none;
  background: transparent;
  border: 0;
  text-align: left;
  width: 100%;
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
  padding: ${({ theme }) => `10px ${theme.space.lg}`};
  color: ${({ theme }) => theme.colors.text};
  font: inherit;
  cursor: ${({ $expandable }) => ($expandable ? "pointer" : "inherit")};
  min-width: 0;

  &:hover {
    background: ${({ theme, $expandable }) =>
      $expandable ? tint(theme.colors.accent, 10) : "transparent"};
  }
`;

const Icon = styled.span<{ $tone: Tone }>`
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  color: ${({ theme, $tone }) =>
    $tone === "accent"
      ? theme.colors.accent
      : $tone === "danger"
        ? theme.colors.danger
        : theme.colors.textMuted};
`;

const Title = styled.span`
  font-size: 13px;
  font-weight: 500;
  color: ${({ theme }) => theme.colors.text};
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

const Sub = styled.div`
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
  padding: 0 ${({ theme }) => theme.space.lg} ${({ theme }) => theme.space.sm};
  min-width: 0;
  word-break: break-word;
`;

const LinkText = styled.button<{ $block?: boolean }>`
  appearance: none;
  background: transparent;
  border: 0;
  padding: 0;
  text-align: left;
  font-size: ${({ $block }) => ($block ? "12px" : "inherit")};
  font-family: inherit;
  color: ${({ theme }) => theme.colors.text};
  cursor: pointer;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  &:hover {
    color: ${({ theme }) => theme.colors.accent};
    text-decoration: underline;
  }
`;
