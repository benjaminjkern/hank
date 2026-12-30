"use client";

// The shortlist board — one company's round, or the role search's (roles from
// many companies, gathered under the company hiring for them, which leads with
// what it does), split by what COMMITTING it does:
// the live rows on top, and a collapsed "Closing these" pile holding every role
// the commit would close (marked pass, or ruled out by the automatic filtering
// before the shortlist ever saw it). A role search has a third outcome: only its
// picks join the watchlist, so they alone sit on top, and everything else still
// in play waits in a collapsed "Staying in your role search" group — what the
// user has to look at before settling is the picks.
//
// Every row carries the SAME three marks (Shortlist / Defer / Close) and exactly
// one is set, so agreeing with Hank costs no clicks and a filtered row shows
// Close already selected. Re-clicking the set mark does nothing: there is no
// no-opinion state to clear to — Defer already means "don't close it, don't
// commit to it". That's also why there's no separate "actually, consider this":
// marking a filtered row Shortlist or Defer is what un-closes it.
//
// A row the user re-marks KEEPS its position, flagged pending, until their next
// chat message relays it — rows never move out from under the cursor, and the
// order within a group never depends on when a row was written. Nothing
// structural happens until that relay either: a mark on a filtered row is a
// proposal, and the un-close waits for Hank to see it. Roles decided in an
// EARLIER round aren't here at all; the company page's never-pursued list is
// where those live. Nothing is final until Hank commits the board in chat.

import { Fragment, useState } from "react";
import styled from "styled-components";

import { useChatStore } from "@/client/chatStore";
import { Button } from "@/client/components/ui/Button";
import { panelLink } from "@/client/panelLink";
import type { BoardScope } from "@/shared/shortlistBoardScope";
import {
  boardGroupOf,
  type BoardGroup,
  type ShortlistBoardTier,
} from "@/shared/shortlistBoardTiers";
import type {
  ShortlistBoardView as ShortlistBoardData,
  ShortlistBoardRow,
} from "@/shared/views/shortlistBoard";

import { Caret } from "./shared/Caret";
import { CompanyLink } from "./shared/CompanyLink";
import { PanelRowCard } from "./shared/negotiation";
import {
  StanceMarks,
  STANCE_OF_VERDICT,
  type StanceValue,
} from "./shared/StanceMarks";

const Root = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.lg};
`;

const Header = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.xs};
  align-items: flex-start;
`;

const H2 = styled.h2`
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: ${({ theme }) => theme.colors.text};
`;

// The empty-round state — shown only when the keep side is LITERALLY empty
// (every row on the board is in the closing pile), so nothing sits above the
// fold. A full-width centered block: big icon, one sentence under it. Same
// 1.5px stroke-on-currentColor language as the stance marks rather than a
// picture.
const EmptyRound = styled.div`
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: ${({ theme }) => theme.space.md};
  width: 100%;
  padding: ${({ theme }) => theme.space.xl} ${({ theme }) => theme.space.lg};
  color: ${({ theme }) => theme.colors.textMuted};
`;

const EmptyRoundMark = styled.span`
  display: inline-flex;
  color: ${({ theme }) => theme.colors.textSubtle};
`;

const EmptyRoundText = styled.span`
  font-size: 13px;
  text-align: center;
`;

const OpenNote = styled.div`
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
`;

const TierSection = styled.section`
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.sm};
`;

const TierHeader = styled.button`
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
  background: transparent;
  cursor: pointer;
  padding: ${({ theme }) => theme.space.xs} 0;
  text-align: left;
`;

const TierTitle = styled.h3`
  font-size: 14px;
  font-weight: 600;
  color: ${({ theme }) => theme.colors.text};
`;

const TierCount = styled.span`
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: ${({ theme }) => theme.colors.textSubtle};
`;

// One company's roles on a search's board, under the company itself. Twice the
// row gap between companies, so a company's roles read as belonging together.
const CompanyBlock = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.sm};
  min-width: 0;

  & + & {
    margin-top: ${({ theme }) => theme.space.sm};
  }
`;

const CompanyHeading = styled.div`
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
`;

const CompanyAbout = styled.div`
  font-size: 12px;
  line-height: 1.45;
  color: ${({ theme }) => theme.colors.textMuted};
  overflow-wrap: anywhere;
`;

const RowTop = styled.div`
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: ${({ theme }) => theme.space.sm};
  min-width: 0;
`;

const RowTitle = styled.span`
  font-size: 14px;
  font-weight: 600;
  color: ${({ theme }) => theme.colors.text};
  min-width: 0;
  overflow-wrap: anywhere;
`;

const RowMeta = styled.div`
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
  overflow-wrap: anywhere;
`;

const RowReason = styled.div`
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
  font-style: italic;
`;

const StanceRow = styled.div`
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.xs};
  flex-wrap: wrap;
`;

// Sits at the end of the stance row: same height as the marks, text rather than
// an icon, so "open this" reads as a different kind of action from "mark this".
const ViewRoleButton = styled(Button).attrs({ $size: "xs" })`
  margin-left: auto;
  white-space: nowrap;
`;

const ScanTag = styled.span`
  font-size: 11px;
  color: ${({ theme }) => theme.colors.textSubtle};
`;

// The two collapsed groups: what each is, and the one sentence that says what
// committing does to it.
const COLLAPSED_GROUPS: Record<
  Exclude<BoardGroup, "keep">,
  { label: string; hint: string }
> = {
  stay: {
    label: "Staying in your role search",
    hint: "Worth a look, but not joining your watchlist. They come back up next time you search; mark one Shortlist to take it now.",
  },
  discard: {
    label: "Closing these",
    hint: "Everything Hank passed on, whichever pass ruled it out — strongest first. Nothing here is closed yet; committing is what closes them, so mark one Shortlist or Defer to pull it back.",
  },
};

function rowMeta(row: ShortlistBoardRow): string {
  return [row.location, row.compensation, row.employmentType]
    .filter(Boolean)
    .join(" · ");
}

// What the row is marked as right now. A row placed by an earlier commit carries
// no stance, so fall back to the group it sits in.
function stanceOf(
  row: ShortlistBoardRow,
  tier: ShortlistBoardTier,
): StanceValue | null {
  if (row.verdict) return STANCE_OF_VERDICT[row.verdict] ?? null;
  if (tier === "picks") return "pick";
  if (tier === "borderline") return "borderline";
  if (tier === "pass") return "pass";
  return null;
}

type PlacedRow = { tier: ShortlistBoardTier; row: ShortlistBoardRow };

type CompanyRows = {
  company: ShortlistBoardRow["company"];
  placed: PlacedRow[];
};

// A search's rows gathered under the company hiring for them, companies in the
// order their first role comes — strongest first, since that is how the server
// orders a group. A company's board names its one company in the header, so
// its rows come back as a single run with no company over it.
function groupByCompany(placed: PlacedRow[]): CompanyRows[] {
  const groups = new Map<string, CompanyRows>();
  for (const p of placed) {
    const key = p.row.company?.id ?? "";
    const group = groups.get(key) ?? { company: p.row.company, placed: [] };
    group.placed.push(p);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function BoardRow({
  scope,
  tier,
  row,
}: {
  scope: BoardScope;
  tier: ShortlistBoardTier;
  row: ShortlistBoardRow;
}) {
  const editShortlistBoard = useChatStore((s) => s.editShortlistBoard);
  const readOnly = useChatStore((s) => s.impersonateSessionId !== null);
  // A commit is mid-flight: the marks freeze, because a mark made now would be
  // silently raced by the commit's stance clear. The store's edit action
  // refuses too; this is the visible half.
  const settling = useChatStore((s) => s.boardSettling);
  const [busy, setBusy] = useState(false);

  const stance = stanceOf(row, tier);

  // Every row carries exactly one of the three, so re-clicking the mark it
  // already has is a no-op rather than an un-select. Defer is the "leave it
  // alone" answer; a fourth no-opinion state made a cleared mark and an accepted
  // proposal indistinguishable to the diff.
  async function mark(next: StanceValue) {
    if (busy || next === stance) return;
    setBusy(true);
    try {
      await editShortlistBoard(scope, row.jobId, next);
    } finally {
      setBusy(false);
    }
  }

  return (
    <PanelRowCard $pending={row.pending}>
      <RowTop>
        <RowTitle>{row.title}</RowTitle>
      </RowTop>
      {rowMeta(row) && <RowMeta>{rowMeta(row)}</RowMeta>}
      {row.reason && <RowReason>{row.reason}</RowReason>}
      {row.overriddenAgentVerdict && (
        <ScanTag>
          Hank had this as {row.overriddenAgentVerdict.toLowerCase()}
          {row.overriddenAgentReason ? ` — ${row.overriddenAgentReason}` : ""}
        </ScanTag>
      )}
      <StanceRow>
        {!readOnly && row.markable && (
          <StanceMarks
            stance={stance}
            onMark={(next) => void mark(next)}
            disabled={busy || settling}
            label={`Your call on ${row.title}`}
          />
        )}
        {busy && <ScanTag>saving…</ScanTag>}
        <ViewRoleButton
          {...panelLink({ mode: "job-detail", jobId: row.jobId })}
        >
          View role →
        </ViewRoleButton>
      </StanceRow>
    </PanelRowCard>
  );
}

function BoardRows({
  scope,
  placed,
}: {
  scope: BoardScope;
  placed: PlacedRow[];
}) {
  return groupByCompany(placed).map(({ company, placed: rows }) => {
    const cards = rows.map(({ tier, row }) => (
      <BoardRow key={row.jobId} scope={scope} tier={tier} row={row} />
    ));
    if (!company) return <Fragment key="rows">{cards}</Fragment>;
    return (
      <CompanyBlock key={company.id}>
        <CompanyHeading>
          <CompanyLink company={company} chipSize={20} heading />
          {company.description && (
            <CompanyAbout>{company.description}</CompanyAbout>
          )}
        </CompanyHeading>
        {cards}
      </CompanyBlock>
    );
  });
}

function CollapsedGroup({
  group,
  scope,
  placed,
}: {
  group: Exclude<BoardGroup, "keep">;
  scope: BoardScope;
  placed: PlacedRow[];
}) {
  const [open, setOpen] = useState(false);
  const { label, hint } = COLLAPSED_GROUPS[group];
  return (
    <TierSection>
      <TierHeader onClick={() => setOpen((o) => !o)}>
        <Caret open={open} />
        <TierTitle>{label}</TierTitle>
        <TierCount>{placed.length}</TierCount>
        {open && <ScanTag>— {hint}</ScanTag>}
      </TierHeader>
      {open && <BoardRows scope={scope} placed={placed} />}
    </TierSection>
  );
}

export function ShortlistBoardView({ board }: { board: ShortlistBoardData }) {
  // The server's tier order IS the render order within each group, so
  // flattening keeps picks ahead of borderline ahead of pass.
  const groups: Record<BoardGroup, PlacedRow[]> = {
    keep: [],
    stay: [],
    discard: [],
  };
  for (const { tier, rows } of board.tiers) {
    const group = groups[boardGroupOf(tier, board.scope.kind)];
    for (const row of rows) group.push({ tier, row });
  }
  const { keep, stay, discard } = groups;

  // Only when NOTHING sits above the fold — every row on the board is in a
  // collapsed group. A board that still shows holds or undecided rows explains
  // itself; the graphic exists for the round where the live area would
  // otherwise just be blank. Short on purpose: Hank explains what happened in
  // the chat beside this, and a second copy of that reasoning on the panel is
  // the same paragraph twice, in the surface with less room for it.
  // Not while a role search is still adding to the board: its passes land long
  // before anything is ranked, so the blank isn't a verdict yet.
  const emptyRound =
    !board.searching && keep.length === 0 && stay.length + discard.length > 0;

  return (
    <Root>
      <Header>
        <H2>
          {board.scope.kind === "company"
            ? `${board.scope.companyName} — shortlist`
            : "Role search — shortlist"}
        </H2>
        {board.scope.kind === "search" && board.scope.directions.length > 0 && (
          <OpenNote>{board.scope.directions.join(" · ")}</OpenNote>
        )}
        {!board.open && (
          <OpenNote>
            This shortlist is locked in — nothing left to decide here. To change
            your mind on a role, just tell Hank in chat.
          </OpenNote>
        )}
      </Header>
      {board.open && emptyRound && (
        <EmptyRound>
          <EmptyRoundMark aria-hidden>
            <svg
              width="48"
              height="48"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-4.2-4.2" />
              <path d="M8.5 11h5" />
            </svg>
          </EmptyRoundMark>
          <EmptyRoundText>Nothing to shortlist this round.</EmptyRoundText>
        </EmptyRound>
      )}
      <TierSection>
        <BoardRows scope={board.scope} placed={keep} />
      </TierSection>
      {stay.length > 0 && (
        <CollapsedGroup group="stay" scope={board.scope} placed={stay} />
      )}
      {discard.length > 0 && (
        <CollapsedGroup group="discard" scope={board.scope} placed={discard} />
      )}
    </Root>
  );
}
