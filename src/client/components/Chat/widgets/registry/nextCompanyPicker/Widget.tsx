"use client";

// Between-pipeline picker. Replaces the silent auto-advance from
// runWhatsNext with user agency: pick a company, pick an open opportunity,
// or jump into finding more companies (or, from the empty state, a role search).
// Rendered in the sticky bar above the
// composer; composer stays active so free-text falls through to the
// walkthrough-agent (the default pipeline for cold-start free text).
//
// Confirm-first rendering (via useSuggestionPicker — see suggestionPicker.tsx
// + docs/ui.md → "Suggestion picker"): defaults to a single confirm card for
// the top *active* item (first `immediate` row) with a "See full list" toggle
// that reveals the Immediate / Deferred / Backlog sections + the "Add
// companies" CTA. When `immediate` is empty it opens straight to the list;
// the `empty` payload still shows just the CTA. Picking a row in the list
// returns to the confirm card (select-then-confirm); confirming a DEFERRED
// company revives it. The submission markers below are unchanged — this is a
// pure presentation layer over the same payload.

import { useState } from "react";

import { useChatStore } from "@/client/chatStore";
import { Button } from "@/client/components/ui/Button";
import { companyLogoUrl } from "@/shared/companyLogo";

import { CompanyLogoChip } from "../../../../RightPanel/shared/CompanyLogoChip";
import { ButtonRow, Meta } from "../../sharedStyles";
import {
  PickerOption,
  PickerSection,
  PickerSectionTitle,
  PickerShowMore,
  SuggestionCard,
  truncateLabel,
  useSuggestionPicker,
} from "../../suggestionPicker";
import {
  buildWidgetSubmissionMessage,
  type NextCompanyPickerCompanyRow,
  type NextCompanyPickerJobRow,
  type NextCompanyPickerOpportunityRow,
  type NextCompanyPickerPayload,
  type NextCompanyPickerReminderRow,
  type NextCompanyPickerRow,
} from "../../types";
import { WidgetShell } from "../../WidgetShell";

type Props = { payload: NextCompanyPickerPayload };

// Per-section cap before the "Show more" expander. 5 keeps the first page
// tight — most users only act on the top of the list; the long tail expands
// once. Deferred shares the same cap.
const BACKLOG_VISIBLE_CAP = 5;
const DEFERRED_VISIBLE_CAP = 5;

export function NextCompanyPickerWidget({ payload }: Props) {
  const send = useChatStore((s) => s.send);
  const [submitting, setSubmitting] = useState(false);
  const [deferredExpanded, setDeferredExpanded] = useState(false);
  const [backlogExpanded, setBacklogExpanded] = useState(false);

  // Optional on the payload type for back-compat with rows persisted before
  // the deferred section existed — treat absent as empty.
  const deferred = payload.deferred ?? [];

  const disabled = submitting;

  // Default suggestion = top *active* item only (first Immediate row). When
  // there's no active item the picker opens straight to the full list, where
  // deferred/backlog rows are still reachable. Hook is called unconditionally
  // (before the empty early-return) per the rules of hooks.
  const picker = useSuggestionPicker<NextCompanyPickerRow>(
    payload.immediate[0] ?? null,
  );

  function confirmPick(row: NextCompanyPickerRow) {
    if (row.kind === "company") void pickCompany(row);
    else if (row.kind === "opportunity") void pickOpportunity(row);
    else if (row.kind === "reminder") void pickReminder(row);
    else void pickJob(row);
  }

  async function pickCompany(row: NextCompanyPickerCompanyRow) {
    if (disabled) return;
    setSubmitting(true);
    try {
      await send(
        buildWidgetSubmissionMessage(
          {
            kind: "next_company_picker",
            choice: "company",
            companyId: row.id,
          },
          `[Continue with ${row.name}]`,
          {
            name: row.name,
            logoUrl: companyLogoUrl(row.sourceUrl, row.logoUrl) || null,
          },
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function pickOpportunity(row: NextCompanyPickerOpportunityRow) {
    if (disabled) return;
    setSubmitting(true);
    try {
      await send(
        buildWidgetSubmissionMessage(
          {
            kind: "next_company_picker",
            choice: "opportunity",
            opportunityId: row.id,
          },
          `[Continue with ${row.label}]`,
          { label: row.label },
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function pickJob(row: NextCompanyPickerJobRow) {
    if (disabled) return;
    setSubmitting(true);
    try {
      await send(
        buildWidgetSubmissionMessage(
          {
            kind: "next_company_picker",
            choice: "job",
            jobId: row.id,
          },
          `[Continue with ${row.title}${row.companyName ? ` at ${row.companyName}` : ""}]`,
          {
            title: row.title,
            companyName: row.companyName,
            logoUrl: companyLogoUrl(row.sourceUrl, row.logoUrl) || null,
          },
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function pickReminder(row: NextCompanyPickerReminderRow) {
    if (disabled) return;
    setSubmitting(true);
    try {
      await send(
        buildWidgetSubmissionMessage(
          {
            kind: "next_company_picker",
            choice: "reminder",
            reminderId: row.id,
          },
          `[Pick up reminder: ${row.note}]`,
          { note: row.note },
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function addCompanies() {
    if (disabled) return;
    setSubmitting(true);
    try {
      await send(
        buildWidgetSubmissionMessage(
          { kind: "next_company_picker", choice: "add_companies" },
          "[Add companies to watchlist]",
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function findRoles() {
    if (disabled) return;
    setSubmitting(true);
    try {
      await send(
        buildWidgetSubmissionMessage(
          { kind: "next_company_picker", choice: "find_roles" },
          "[Find roles]",
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (payload.empty) {
    return (
      <WidgetShell
        title="Nothing in the queue"
        footer={
          <ButtonRow>
            <Button
              $variant="primary"
              onClick={addCompanies}
              disabled={disabled}
            >
              Add companies to watchlist
            </Button>
            <Button onClick={findRoles} disabled={disabled}>
              Find roles
            </Button>
          </ButtonRow>
        }
      >
        <Meta>
          Your watchlist is empty. Pick companies to follow, or go straight to
          roles that fit.
        </Meta>
      </WidgetShell>
    );
  }

  const totalCount =
    payload.immediate.length + deferred.length + payload.backlog.length;
  const minimizedSummary = `What's next · ${totalCount} item${totalCount === 1 ? "" : "s"}`;

  // ---- confirm view: the single top-active suggestion ----
  const selected = picker.selected;
  if (picker.view === "confirm" && selected) {
    const name = rowDisplayName(selected);
    // Only Immediate (active) rows are auto-suggested, but the user can pick a
    // PAUSED company from the full list — confirming it revives it, so the
    // button names that explicitly.
    const reviving =
      selected.kind === "company" && selected.status === "PAUSED";
    const primaryLabel =
      selected.kind === "job"
        ? jobPrimaryLabel(selected)
        : selected.kind === "reminder"
          ? "Pick this up"
          : reviving
            ? `Bring ${truncateLabel(name)} back and start`
            : `Start with ${truncateLabel(name)}`;
    return (
      <WidgetShell
        title="What's next?"
        minimizable
        disabled={disabled}
        minimizedSummary={minimizedSummary}
        footer={
          <ButtonRow>
            <Button
              $variant="primary"
              onClick={() => confirmPick(selected)}
              disabled={disabled}
            >
              {primaryLabel}
            </Button>
            <Button $variant="text" onClick={picker.seeAll} disabled={disabled}>
              See full list
            </Button>
          </ButtonRow>
        }
      >
        <SuggestionCard
          avatar={<Avatar row={selected} />}
          name={name}
          subtitle={rowSubtitle(selected)}
        />
      </WidgetShell>
    );
  }

  // ---- list view: the full multi-section list ----
  const deferredVisible = deferredExpanded
    ? deferred
    : deferred.slice(0, DEFERRED_VISIBLE_CAP);
  const deferredHidden = deferred.length - deferredVisible.length;

  const backlogVisible = backlogExpanded
    ? payload.backlog
    : payload.backlog.slice(0, BACKLOG_VISIBLE_CAP);
  const backlogHidden = payload.backlog.length - backlogVisible.length;
  const selectedKey = selected ? rowKey(selected) : null;

  return (
    <WidgetShell
      title="What's next?"
      minimizable
      disabled={disabled}
      minimizedSummary={minimizedSummary}
      footer={
        <ButtonRow>
          {selected && (
            <Button $variant="text" onClick={picker.back} disabled={disabled}>
              ← Back
            </Button>
          )}
          <Button onClick={addCompanies} disabled={disabled}>
            Add companies to watchlist
          </Button>
        </ButtonRow>
      }
    >
      {payload.immediate.length > 0 && (
        <PickerSection>
          <PickerSectionTitle>Immediate</PickerSectionTitle>
          {payload.immediate.map((row) => (
            <RowButton
              key={rowKey(row)}
              row={row}
              disabled={disabled}
              highlighted={rowKey(row) === selectedKey}
              onChoose={picker.choose}
            />
          ))}
        </PickerSection>
      )}
      {deferred.length > 0 && (
        <PickerSection>
          <PickerSectionTitle>Paused</PickerSectionTitle>
          {deferredVisible.map((row) => (
            <RowButton
              key={rowKey(row)}
              row={row}
              disabled={disabled}
              highlighted={rowKey(row) === selectedKey}
              onChoose={picker.choose}
            />
          ))}
          {deferredHidden > 0 && (
            <PickerShowMore
              type="button"
              onClick={() => setDeferredExpanded(true)}
              disabled={disabled}
            >
              Show {deferredHidden} more
            </PickerShowMore>
          )}
        </PickerSection>
      )}
      {payload.backlog.length > 0 && (
        <PickerSection>
          <PickerSectionTitle>Backlog</PickerSectionTitle>
          {backlogVisible.map((row) => (
            <RowButton
              key={rowKey(row)}
              row={row}
              disabled={disabled}
              highlighted={rowKey(row) === selectedKey}
              onChoose={picker.choose}
            />
          ))}
          {backlogHidden > 0 && (
            <PickerShowMore
              type="button"
              onClick={() => setBacklogExpanded(true)}
              disabled={disabled}
            >
              Show {backlogHidden} more
            </PickerShowMore>
          )}
        </PickerSection>
      )}
    </WidgetShell>
  );
}

function rowKey(row: NextCompanyPickerRow): string {
  return `${row.kind}:${row.id}`;
}

// Every row leads with a company where it has one: a role row's title alone
// doesn't say where it is, and titles repeat across companies. The role moves
// into the subtitle, ahead of what the row is asking for.
function rowDisplayName(row: NextCompanyPickerRow): string {
  if (row.kind === "company") return row.name;
  if (row.kind === "opportunity") return row.label;
  if (row.kind === "reminder") return row.note;
  return row.companyName ?? row.title;
}

function rowSubtitle(row: NextCompanyPickerRow): string {
  if (row.kind === "job" && row.companyName) {
    return `${row.title} — ${row.subtitle}`;
  }
  return row.subtitle;
}

// Confirm-button label for a picked job row — phrased by what the user is about
// to do, derived from the job's status.
function jobPrimaryLabel(row: NextCompanyPickerJobRow): string {
  const title = truncateLabel(row.title);
  if (row.status === "INTERVIEW_SCHEDULED") return `Prepare for ${title}`;
  if (row.status === "INTERVIEW_DEBRIEF") return `Debrief ${title}`;
  if (row.status === "OFFERED") return `Review ${title} offer`;
  if (row.status === "WAITING_ON_RESPONSE") return `Follow up on ${title}`;
  return `Open ${title}`;
}

type RowButtonProps = {
  row: NextCompanyPickerRow;
  disabled: boolean;
  highlighted: boolean;
  onChoose: (row: NextCompanyPickerRow) => void;
};

function RowButton({ row, disabled, highlighted, onChoose }: RowButtonProps) {
  return (
    <PickerOption
      avatar={<Avatar row={row} />}
      name={rowDisplayName(row)}
      subtitle={rowSubtitle(row)}
      onClick={() => onChoose(row)}
      disabled={disabled}
      highlighted={highlighted}
    />
  );
}

function Avatar({ row }: { row: NextCompanyPickerRow }) {
  // An opportunity has no company logo — its monogram is the whole avatar.
  if (row.kind === "opportunity") {
    return <CompanyLogoChip logoUrl={null} name={row.label} size={28} />;
  }
  // The rest carry a company's logo/source for the chip where they have one, and
  // fall back to a monogram of the row's own name.
  return (
    <CompanyLogoChip
      logoUrl={companyLogoUrl(row.sourceUrl, row.logoUrl)}
      name={rowDisplayName(row)}
      size={28}
    />
  );
}
