// The shortlist board view's loader — every role a round is still deciding on
// one board (a company's, or the role search's), grouped by stance, each row
// carrying the rationale its deciding pass wrote. Feeds the panel's board
// screen (GET /api/companies/[id]/shortlist-board and
// GET /api/job-search/board), Hank's board context block, and the
// show_shortlist_board / show_job_search tools. The payload types are
// shared/views/shortlistBoard.ts.
//
// The stance columns this reads are written elsewhere: the seed
// (procedures/registry/shortlist), the edit paths (setBoardStance), and the
// commit that clears them (entities/companies/commitShortlist).

import { prisma } from "@/server/db/prisma";
import {
  isOnBoard,
  isOverridden,
  isPending,
  liveVerdict,
  placedVerdict,
  STANCE_WORDS,
  type PlaceableRow,
} from "@/server/entities/jobs/boardStance";
import { getRunningJobSearch } from "@/server/entities/jobs/jobSearch";
import {
  boardScopeWhere,
  isStanceable,
  CONSIDERED_STATUSES,
} from "@/server/entities/jobs/shortlistPool";
import {
  JobInteractionStatus,
  ProposedVerdict,
} from "@/server/generated/prisma/client";
import { companyLogoUrl } from "@/shared/companyLogo";
import type { BoardScope } from "@/shared/shortlistBoardScope";
import {
  boardGroupOf,
  SHORTLIST_BOARD_TIERS,
  type ShortlistBoardTier,
} from "@/shared/shortlistBoardTiers";
import type {
  ShortlistBoardRow,
  ShortlistBoardScope,
  ShortlistBoardView,
} from "@/shared/views/shortlistBoard";

export type BoardCounts = {
  picked: number;
  borderline: number;
  // Everything the commit would close — the ranker's passes AND the roles the
  // earlier filtering ruled out. One number, because the board shows them as
  // one pile and the user reads them as one outcome.
  closing: number;
  total: number;
};

export function countBoard(board: ShortlistBoardView): BoardCounts {
  const count = (tier: ShortlistBoardTier) =>
    board.tiers.find((t) => t.tier === tier)?.rows.length ?? 0;
  const closing = board.tiers
    .filter((t) => boardGroupOf(t.tier, board.scope.kind) === "discard")
    .reduce((sum, t) => sum + t.rows.length, 0);
  const total = board.tiers.reduce((sum, t) => sum + t.rows.length, 0);
  return {
    picked: count("picks"),
    borderline: count("borderline"),
    closing,
    total,
  };
}

function tierFor(row: PlaceableRow): ShortlistBoardTier {
  // The board groups by DECISION, not by how much is known about the role: a
  // still-unread role someone marked belongs with the other roles carrying that
  // mark, or the proposal reads as if it were never made.
  const placed = placedVerdict(row);
  if (placed === ProposedVerdict.PICK) return "picks";
  if (placed === ProposedVerdict.BORDERLINE) return "borderline";
  if (placed === ProposedVerdict.PASS) return "pass";
  if (row.status === JobInteractionStatus.NEW) return "notReadYet";
  // A defer with a reason of its own is the user parking a role deliberately —
  // distinct from this round's "outranked", which IS the borderline group.
  if (row.status === JobInteractionStatus.DEFERRED) return "onHold";
  return "undecided";
}

// Null when there is no such board: the company doesn't exist, or no search
// has roles waiting to be settled.
export async function loadShortlistBoard(
  userId: string,
  scope: BoardScope,
): Promise<ShortlistBoardView | null> {
  const company =
    scope.kind === "company"
      ? await prisma.company.findUnique({
          where: { id: scope.companyId },
          select: { id: true, name: true, slug: true },
        })
      : null;
  if (scope.kind === "company" && !company) return null;

  const loadRunningSearch =
    scope.kind === "search" ? getRunningJobSearch(userId) : null;
  const rows = await prisma.jobInteraction.findMany({
    // Considered roles, plus this round's closes. Skipping the decided tail in
    // the QUERY keeps a long-worked company cheap to load (a board showing 30
    // live roles shouldn't read 220 rows to find them).
    where: {
      userId,
      ...boardScopeWhere(scope),
      status: { in: CONSIDERED_STATUSES },
    },
    select: {
      jobSearchId: true,
      status: true,
      agentVerdict: true,
      agentReason: true,
      userVerdict: true,
      placementVerdict: true,
      deferReason: true,
      deferNote: true,
      closeNote: true,
      updatedAt: true,
      job: {
        select: {
          id: true,
          slug: true,
          title: true,
          locationAndArrangement: true,
          compensation: true,
          employmentType: true,
          sourceUrl: true,
          company: {
            select: {
              id: true,
              name: true,
              slug: true,
              sourceUrl: true,
              logoUrl: true,
              description: true,
            },
          },
        },
      },
    },
    // How far the role got, then how strong the read was, then alphabetical —
    // and NOTHING here may derive from a write timestamp. `updatedAt` is
    // `@updatedAt`, so ordering by it made every mark bump its own row to the
    // top of the group: the button moved out from under the cursor the instant
    // it was pressed.
    //
    // `eliminatedBy` leads because it is the only fit signal most of the closing
    // pile has: a role dropped by the metadata pass was never read, so it has no
    // matchBucket at all, and sorting those rows by a column that is null on
    // nearly all of them left the pile alphabetical. Its enum is declared
    // furthest-first (PRE_SCAN, SCAN, SHORTLIST), so DESC puts the roles that
    // survived longest on top; nulls (nothing eliminated them) sort first, which
    // is where the live rows belong anyway.
    orderBy: [
      { eliminatedBy: { sort: "desc", nulls: "first" } },
      { matchBucket: { sort: "asc", nulls: "last" } },
      { matchScore: { sort: "desc", nulls: "last" } },
      { job: { title: "asc" } },
    ],
  });

  // A proposal is on the table iff some row carries a stance. Committing clears
  // them all, which is what CLOSES the board: nothing is editable afterwards,
  // because the decision has been made and re-opening it is a fresh round.
  const open = rows.some(isOnBoard);

  const byTier = new Map<ShortlistBoardTier, ShortlistBoardRow[]>();
  let pendingCount = 0;
  for (const r of rows) {
    const tier = tierFor(r);
    const onBoard = isOnBoard(r);
    const pending = isPending(r);

    if (pending) pendingCount++;
    // On an overridden row the rationale moves to `overriddenAgentReason`, which
    // renders it attributed to Hank. Leaving it here too printed one string
    // twice — the plain line and "Hank had this as X — <same string>".
    const overridden = isOverridden(r);
    // The deferNote is the fallback even for a row that IS on the board: a
    // previously-deferred role the user marked by hand carries a stance but no
    // agentReason, and blanking its line erased the one piece of history the
    // row had ("why was this parked?") the moment it was touched.
    const reason =
      r.status === JobInteractionStatus.CLOSED
        ? r.closeNote
        : overridden
          ? null
          : ((onBoard ? r.agentReason : null) ??
            (r.status === JobInteractionStatus.DEFERRED ? r.deferNote : null));
    const list = byTier.get(tier) ?? [];
    list.push({
      jobId: r.job.id,
      jobSlug: r.job.slug,
      title: r.job.title,
      company:
        scope.kind === "search" && r.job.company
          ? {
              id: r.job.company.id,
              name: r.job.company.name,
              slug: r.job.company.slug,
              logoUrl: companyLogoUrl(
                r.job.company.sourceUrl,
                r.job.company.logoUrl,
              ),
              description: r.job.company.description,
            }
          : null,
      location: r.job.locationAndArrangement,
      compensation: r.job.compensation,
      employmentType: r.job.employmentType,
      sourceUrl: r.job.sourceUrl,
      status: r.status,
      reason,
      verdict: liveVerdict(r),
      // Hank's side, shown only when the user has overruled him — on an
      // untouched row his reason IS the row's reason, above.
      overriddenAgentVerdict: overridden ? r.agentVerdict : null,
      overriddenAgentReason: overridden ? r.agentReason : null,
      pending,
      // Only while a proposal is open: a committed board is a record, not a
      // working surface. Changing a decided role is a conversation with Hank
      // ("actually, close that one"), not a click here. This round's filtered
      // rows are included — correcting the filtering is the point of showing
      // it, and committing closes that door with the rest of the board.
      markable: open && isStanceable(r.status),
    });
    byTier.set(tier, list);
  }

  let boardScope: ShortlistBoardScope;
  if (company) {
    boardScope = {
      kind: "company",
      companyId: company.id,
      companyName: company.name,
      companySlug: company.slug,
    };
  } else {
    if (rows.length === 0) return null;
    const searches = await prisma.jobSearch.findMany({
      where: {
        id: { in: [...new Set(rows.flatMap((r) => r.jobSearchId ?? []))] },
      },
      orderBy: { createdAt: "asc" },
      select: { direction: true },
    });
    boardScope = {
      kind: "search",
      directions: searches.map((s) => s.direction),
    };
  }

  return {
    scope: boardScope,
    searching: (await loadRunningSearch) !== null,
    open,
    pendingCount,
    openThreadCount: 0,
    tiers: SHORTLIST_BOARD_TIERS.flatMap((tier) => {
      const tierRows = byTier.get(tier);
      return tierRows ? [{ tier, rows: tierRows }] : [];
    }),
  };
}

const TIER_LABELS: Record<ShortlistBoardTier, string> = {
  picks: "Picks",
  borderline: "Borderline",
  pass: "Recommended pass",
  undecided: "Undecided",
  notReadYet: "Not read yet",
  onHold: "On hold",
};

// The groups the user is weighing. The rest are piles, and a pile can run to
// hundreds of roles.
const LISTED_TIERS: ShortlistBoardTier[] = ["picks", "borderline", "undecided"];

// Agent-facing rendering, one line per role. `full` lists every role, for the
// tools that read a board back. Without it, it's the block in Hank's prompt on
// every call while a board is open, so a pile is a count plus the rows the user
// has a hand in.
export function renderShortlistBoardText(
  board: ShortlistBoardView,
  opts?: { full?: boolean },
): string {
  const lines: string[] = [
    `Shortlist board — ${boardTitle(board)}${board.searching ? " (a role search is still adding to this one, so it can't be settled yet and what's here isn't the result)" : board.open ? " (negotiation open)" : ""}:`,
  ];
  for (const { tier, rows } of board.tiers) {
    const label = TIER_LABELS[tier];
    const listed =
      opts?.full || LISTED_TIERS.includes(tier)
        ? rows
        : rows.filter((r) => r.pending || r.overriddenAgentVerdict);
    lines.push(
      listed.length === rows.length
        ? `- ${label}:`
        : `- ${label}: ${rows.length} role${rows.length === 1 ? "" : "s"}${listed.length > 0 ? ", including" : ""}`,
    );
    for (const row of listed) {
      const bits = [
        row.jobSlug ? `slug ${row.jobSlug}` : null,
        row.company ? `at ${row.company.name}` : null,
        row.location,
        // A pending row is drawn under its OLD group, so name the new mark
        // rather than letting the grouping imply a stance the user changed.
        row.pending
          ? `the user just marked this ${row.verdict ? STANCE_WORDS[row.verdict] : "undecided"}`
          : row.overriddenAgentVerdict
            ? `the user overruled your ${STANCE_WORDS[row.overriddenAgentVerdict]}`
            : null,
      ].filter(Boolean);
      lines.push(
        `  - ${row.title}${bits.length ? ` (${bits.join(", ")})` : ""}${row.reason ? ` — ${row.reason}` : ""}`,
      );
    }
  }
  return lines.join("\n");
}

// What the board is about, as Hank names it.
function boardTitle(board: ShortlistBoardView): string {
  return board.scope.kind === "company"
    ? board.scope.companyName
    : `role search${board.scope.directions.length ? ` (${board.scope.directions.join("; ")})` : ""}`;
}
