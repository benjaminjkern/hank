"use client";

// The card that follows an add: the roles a role search picked, or the
// companies a discovery round landed. It is the next step after the add — not
// the general what's-next picker, which answers a question the user didn't ask.
//
// Confirm-first like the other pickers (see ../../suggestionPicker.tsx): the
// first row as the suggestion, "See all N" for the rest. Every row leads with
// its company — a role search's titles repeat across companies, so the company
// is what tells two picks apart. A discovery card also offers another round,
// and when the round added nothing, the way out. A role search's card offers a
// company search steered by the companies its picks are at.

import { useState } from "react";

import { useChatStore } from "@/client/chatStore";
import { Button } from "@/client/components/ui/Button";
import { companyLogoUrl } from "@/shared/companyLogo";

import { CompanyLogoChip } from "../../../../RightPanel/shared/CompanyLogoChip";
import { ButtonRow, Meta } from "../../sharedStyles";
import {
  PickerOption,
  PickerSection,
  PickerShowMore,
  SuggestionCard,
  truncateLabel,
  useSuggestionPicker,
} from "../../suggestionPicker";
import {
  buildWidgetSubmissionMessage,
  type JustAddedPickerPayload,
} from "../../types";
import { WidgetShell } from "../../WidgetShell";

type Props = { payload: JustAddedPickerPayload };

// Rows shown before "Show N more" in the full list.
const VISIBLE_CAP = 5;

// One row, whichever kind of add it came from. `detail` is what sits under the
// company name: the role, or what the company does.
type Row =
  | {
      kind: "role";
      id: string;
      companyId: string;
      company: string;
      detail: string;
      logo: string | null;
    }
  | {
      kind: "company";
      id: string;
      company: string;
      detail: string | null;
      logo: string | null;
    };

function rowsOf(payload: JustAddedPickerPayload): Row[] {
  if (payload.source === "role_search") {
    return payload.roles.map((r) => ({
      kind: "role",
      id: r.jobId,
      companyId: r.companyId,
      company: r.companyName,
      detail: r.title,
      logo: companyLogoUrl(r.sourceUrl, r.logoUrl) || null,
    }));
  }
  return payload.companies.map((c) => ({
    kind: "company",
    id: c.companyId,
    company: c.name,
    detail: c.description,
    logo: companyLogoUrl(c.sourceUrl, c.logoUrl) || null,
  }));
}

export function JustAddedPickerWidget({ payload }: Props) {
  const send = useChatStore((s) => s.send);
  const [submitting, setSubmitting] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const rows = rowsOf(payload);
  const discovery = payload.source === "discovery";
  // Hook before the empty early-return, per the rules of hooks.
  const picker = useSuggestionPicker<Row>(rows[0] ?? null);
  const disabled = submitting;

  async function submit(run: () => Promise<void>) {
    if (disabled) return;
    setSubmitting(true);
    try {
      await run();
    } finally {
      setSubmitting(false);
    }
  }

  function start(row: Row) {
    void submit(() =>
      send(
        row.kind === "role"
          ? buildWidgetSubmissionMessage(
              { kind: "just_added_picker", choice: "role", jobId: row.id },
              `[Start with ${row.detail} at ${row.company}]`,
              {
                title: row.detail,
                companyName: row.company,
                logoUrl: row.logo,
              },
            )
          : buildWidgetSubmissionMessage(
              {
                kind: "just_added_picker",
                choice: "company",
                companyId: row.id,
              },
              `[Start with ${row.company}]`,
              { name: row.company, logoUrl: row.logo },
            ),
      ),
    );
  }

  function findMore() {
    void submit(() =>
      send(
        buildWidgetSubmissionMessage(
          { kind: "just_added_picker", choice: "find_more" },
          "[Find more]",
        ),
      ),
    );
  }

  function findSimilar() {
    const companyIds = [
      ...new Set(rows.flatMap((r) => (r.kind === "role" ? [r.companyId] : []))),
    ];
    void submit(() =>
      send(
        buildWidgetSubmissionMessage(
          {
            kind: "just_added_picker",
            choice: "similar_companies",
            companyIds,
          },
          "[Find similar companies]",
        ),
      ),
    );
  }

  function done() {
    void submit(() =>
      send(
        buildWidgetSubmissionMessage(
          {
            kind: "just_added_picker",
            choice: "done",
            settled: discovery ? payload.passedCount : 0,
          },
          "[Done adding]",
        ),
      ),
    );
  }

  // The one way on from the card that isn't starting on a row: another round
  // of discovery, or a company search steered by the picks' companies.
  const findMoreButton = discovery ? (
    <Button onClick={findMore} disabled={disabled}>
      Find more
    </Button>
  ) : (
    <Button onClick={findSimilar} disabled={disabled}>
      Find similar companies
    </Button>
  );

  if (rows.length === 0) {
    return (
      <WidgetShell
        title="Nothing added"
        footer={
          discovery && (
            <ButtonRow>
              {findMoreButton}
              <Button $variant="primary" onClick={done} disabled={disabled}>
                Done adding
              </Button>
            </ButtonRow>
          )
        }
      >
        <Meta>Nothing new landed this round.</Meta>
      </WidgetShell>
    );
  }

  const title = discovery
    ? `Added ${rows.length} ${rows.length === 1 ? "company" : "companies"}`
    : `Your ${rows.length === 1 ? "pick" : `${rows.length} picks`}`;

  const selected = picker.selected;
  if (picker.view === "confirm" && selected) {
    return (
      <WidgetShell
        title={title}
        minimizable
        disabled={disabled}
        minimizedSummary={title}
        footer={
          <ButtonRow>
            <Button
              $variant="primary"
              onClick={() => start(selected)}
              disabled={disabled}
            >
              Start with {truncateLabel(selected.company)}
            </Button>
            {rows.length > 1 && (
              <Button
                $variant="text"
                onClick={picker.seeAll}
                disabled={disabled}
              >
                See all {rows.length}
              </Button>
            )}
            {findMoreButton}
          </ButtonRow>
        }
      >
        <SuggestionCard
          avatar={<Avatar row={selected} />}
          name={selected.company}
          subtitle={selected.detail}
        />
      </WidgetShell>
    );
  }

  const visible = expanded ? rows : rows.slice(0, VISIBLE_CAP);
  const hidden = rows.length - visible.length;
  return (
    <WidgetShell
      title={title}
      minimizable
      disabled={disabled}
      minimizedSummary={title}
      footer={
        <ButtonRow>
          {selected && (
            <Button $variant="text" onClick={picker.back} disabled={disabled}>
              ← Back
            </Button>
          )}
          {findMoreButton}
        </ButtonRow>
      }
    >
      <PickerSection>
        {visible.map((row) => (
          <PickerOption
            key={row.id}
            avatar={<Avatar row={row} />}
            name={row.company}
            subtitle={row.detail}
            onClick={() => picker.choose(row)}
            disabled={disabled}
            highlighted={row.id === selected?.id}
          />
        ))}
        {hidden > 0 && (
          <PickerShowMore
            type="button"
            onClick={() => setExpanded(true)}
            disabled={disabled}
          >
            Show {hidden} more
          </PickerShowMore>
        )}
      </PickerSection>
    </WidgetShell>
  );
}

function Avatar({ row }: { row: Row }) {
  return <CompanyLogoChip logoUrl={row.logo} name={row.company} size={28} />;
}
