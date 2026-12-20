"use client";

// In-company picker. Fires after SCANNED jobs have been triaged (the
// shortlist board handles SCANNED → SHORTLISTED separately) and
// before the runner would auto-focus the stalest SHORTLISTED job. The user
// picks which job to walk through next from two buckets:
//
//   - Shortlisted (sorted stalest-updatedAt first)
//   - Deferred    (sorted earliest deferredUntil first, nulls last)
//
// Picking a Deferred row revives it server-side (status → SHORTLISTED + defer
// fields cleared) inside the same transaction. The
// "Done with this company" button wraps the company as CAUGHT_UP — same
// effect as the legacy auto-CAUGHT_UP path when no SHORTLISTED jobs remain.
//
// Confirm-first rendering (via useSuggestionPicker — see suggestionPicker.tsx
// + docs/ui.md → "Suggestion picker"): defaults to a single confirm card for
// the top *active* item (first Shortlisted job) with a "See full list" toggle
// that reveals the two buckets + the "Done with this company" button. When
// there are no Shortlisted jobs it opens straight to the list. Picking a row
// in the list returns to the confirm card (select-then-confirm); confirming a
// Deferred job uses the revive wording. Submit markers are unchanged — this is
// a pure presentation layer over the same payload.

import { useState } from "react";

import { useChatStore } from "@/client/chatStore";
import { Button } from "@/client/components/ui/Button";

import { ButtonRow, Meta } from "../../sharedStyles";
import {
  PickerRow,
  PickerRowBody,
  PickerRowName,
  PickerRowSubtitle,
  PickerSection,
  PickerSectionTitle,
  PickerShowMore,
  SuggestionCard,
  truncateLabel,
  useSuggestionPicker,
} from "../../suggestionPicker";
import {
  buildWidgetSubmissionMessage,
  type NextJobPickerDeferredRow,
  type NextJobPickerPayload,
  type NextJobPickerShortlistedRow,
} from "../../types";
import { WidgetShell } from "../../WidgetShell";

// Unified row type for the picker: a SHORTLISTED or DEFERRED job, tagged with
// its bucket so the confirm card can name the revive case and the submit can
// keep the existing visible-label distinction.
type JobItem =
  | { bucket: "shortlisted"; row: NextJobPickerShortlistedRow }
  | { bucket: "deferred"; row: NextJobPickerDeferredRow };

type Props = { payload: NextJobPickerPayload };

// Per-bucket cap before the "Show N more" expander. 5 keeps the first page
// scannable while leaving room for both buckets to show side-by-side without
// dwarfing each other. Users with long backlogs expand once per bucket.
const BUCKET_VISIBLE_CAP = 5;

export function NextJobPickerWidget({ payload }: Props) {
  const send = useChatStore((s) => s.send);
  const [submitting, setSubmitting] = useState(false);
  const [shortlistedExpanded, setShortlistedExpanded] = useState(false);
  const [deferredExpanded, setDeferredExpanded] = useState(false);

  const disabled = submitting;

  // Default suggestion = top *active* item only (first Shortlisted job). When
  // there's none the picker opens straight to the full list, where deferred
  // rows are still reachable.
  const picker = useSuggestionPicker<JobItem>(
    payload.shortlisted[0]
      ? { bucket: "shortlisted", row: payload.shortlisted[0] }
      : null,
  );

  async function pick(item: JobItem) {
    if (disabled) return;
    setSubmitting(true);
    try {
      await send(
        buildWidgetSubmissionMessage(
          {
            kind: "next_job_picker",
            companyId: payload.companyId,
            choice: "pick",
            jobId: item.row.jobId,
          },
          item.bucket === "deferred"
            ? `[Revive ${item.row.title}]`
            : `[Work on ${item.row.title}]`,
          { jobTitle: item.row.title, bucket: item.bucket },
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function markCaughtUp() {
    if (disabled) return;
    setSubmitting(true);
    try {
      await send(
        buildWidgetSubmissionMessage(
          {
            kind: "next_job_picker",
            companyId: payload.companyId,
            choice: "caught_up",
          },
          `[Done with ${payload.companyName}]`,
          { companyName: payload.companyName },
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  const totalCount = payload.shortlisted.length + payload.deferred.length;
  const minimizedSummary = `${payload.companyName} · ${totalCount} job${totalCount === 1 ? "" : "s"}`;
  const title = `What's next at ${payload.companyName}?`;

  // ---- confirm view: the single top-active suggestion ----
  const selected = picker.selected;
  if (picker.view === "confirm" && selected) {
    const reviving = selected.bucket === "deferred";
    const jobTitle = selected.row.title;
    const primaryLabel = reviving
      ? `Bring ${truncateLabel(jobTitle)} back and walk through`
      : `Walk through ${truncateLabel(jobTitle)}`;
    return (
      <WidgetShell
        title={title}
        minimizable
        disabled={disabled}
        minimizedSummary={minimizedSummary}
        footer={
          <ButtonRow>
            <Button
              $variant="primary"
              onClick={() => pick(selected)}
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
        <SuggestionCard name={jobTitle} subtitle={itemSubtitle(selected)} />
      </WidgetShell>
    );
  }

  // ---- list view: the full Shortlisted / Deferred buckets ----
  const shortlistedVisible = shortlistedExpanded
    ? payload.shortlisted
    : payload.shortlisted.slice(0, BUCKET_VISIBLE_CAP);
  const shortlistedHidden =
    payload.shortlisted.length - shortlistedVisible.length;

  const deferredVisible = deferredExpanded
    ? payload.deferred
    : payload.deferred.slice(0, BUCKET_VISIBLE_CAP);
  const deferredHidden = payload.deferred.length - deferredVisible.length;
  const selectedJobId = selected?.row.jobId ?? null;

  return (
    <WidgetShell
      title={title}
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
          <Button onClick={markCaughtUp} disabled={disabled}>
            Done with this company
          </Button>
        </ButtonRow>
      }
    >
      {payload.shortlisted.length > 0 && (
        <PickerSection>
          <PickerSectionTitle>Shortlisted</PickerSectionTitle>
          {shortlistedVisible.map((row) => (
            <PickerRow
              key={row.jobId}
              type="button"
              onClick={() => picker.choose({ bucket: "shortlisted", row })}
              disabled={disabled}
              $highlighted={row.jobId === selectedJobId}
            >
              <PickerRowBody>
                <PickerRowName>{row.title}</PickerRowName>
                {(row.location || row.compensation) && (
                  <PickerRowSubtitle>
                    {[row.location, row.compensation]
                      .filter(Boolean)
                      .join(" · ")}
                  </PickerRowSubtitle>
                )}
              </PickerRowBody>
            </PickerRow>
          ))}
          {shortlistedHidden > 0 && (
            <PickerShowMore
              type="button"
              onClick={() => setShortlistedExpanded(true)}
              disabled={disabled}
            >
              Show {shortlistedHidden} more
            </PickerShowMore>
          )}
        </PickerSection>
      )}
      {payload.deferred.length > 0 && (
        <PickerSection>
          <PickerSectionTitle>Deferred</PickerSectionTitle>
          {deferredVisible.map((row) => (
            <PickerRow
              key={row.jobId}
              type="button"
              onClick={() => picker.choose({ bucket: "deferred", row })}
              disabled={disabled}
              $highlighted={row.jobId === selectedJobId}
            >
              <PickerRowBody>
                <PickerRowName>{row.title}</PickerRowName>
                <PickerRowSubtitle>{deferredSubtitle(row)}</PickerRowSubtitle>
              </PickerRowBody>
            </PickerRow>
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
      {totalCount === 0 && (
        <Meta>
          Nothing open at {payload.companyName}. Mark caught up to move on.
        </Meta>
      )}
    </WidgetShell>
  );
}

// Subtitle line for the confirm card — location/comp for a shortlisted job,
// location + defer reason for a deferred one.
function itemSubtitle(item: JobItem): string {
  if (item.bucket === "shortlisted") {
    return [item.row.location, item.row.compensation]
      .filter(Boolean)
      .join(" · ");
  }
  return deferredSubtitle(item.row);
}

function deferredSubtitle(row: NextJobPickerDeferredRow): string {
  const reason = row.deferReason
    ? formatDeferReason(row.deferReason)
    : "Deferred";
  return [row.location, reason].filter(Boolean).join(" · ");
}

function formatDeferReason(reason: string): string {
  // JobDeferReason enum names → human strings. The payload types this as a bare
  // string (the client doesn't bind to the Prisma enum), so an unrecognized
  // reason falls back to the raw value rather than rendering blank.
  switch (reason) {
    case "OUTRANKED":
      return "Outranked for now";
    case "OTHER":
      return "Deferred";
    default:
      return reason;
  }
}
