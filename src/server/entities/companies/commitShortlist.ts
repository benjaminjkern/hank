// Commit a shortlist board — one company's, or the role search's — the moment
// the negotiation ends and statuses actually change. Every row carrying a
// stance is decided:
//   PICK       → SHORTLISTED
//   BORDERLINE → DEFERRED (OUTRANKED), deferNote ← the stance reason
//   PASS       → CLOSED (NOT_A_MATCH), closeNote ← the stance reason — except
//                on a role whose application the user had started, which is
//                set aside like a BORDERLINE instead. The commit never closes
//                work in progress; closing one is an explicit close_job.
// A row the user cleared to undecided decides nothing but still comes off the
// board; rows never on it are untouched, and the next seed covers them.
// Anything picked bumps the company to APPLYING; the whole decision collapses
// to ONE SHORTLIST_RAN company event (batch-seam rule).
//
// A search's board spans companies, most of them not on the watchlist. Settling
// it is what puts the ones behind a pick or a hold there (a held role needs a
// company page to be found again), and what moves its roles onto those
// companies' own boards by clearing the search marker. Companies behind passes
// alone get no watchlist entry. Each company the commit touched gets its own
// SHORTLIST_RAN event.
//
// A coherent set of writes in one transaction — a mutation, not a chain of
// steps — which is why it lives in entities (same shape as closeCompany).

import { bulkUpdate, type Database } from "@/server/db/bulkUpdate";
import { prisma } from "@/server/db/prisma";
import { planJobEvents } from "@/server/entities/jobs/logJobEvents";
import type { LogJobEventInput } from "@/server/entities/jobs/logJobEvents";
import {
  boardScopeWhere,
  isStanceable,
  onBoardWhere,
} from "@/server/entities/jobs/shortlistPool";
import type { Prisma } from "@/server/generated/prisma/client";
import {
  CompanyEventType,
  CompanyStatus,
  JobCloseReason,
  JobDeferReason,
  JobEventType,
  JobInteractionStatus,
  ProposedVerdict,
} from "@/server/generated/prisma/client";
import type { BoardScope } from "@/shared/shortlistBoardScope";

import { logCompanyEvent, logCompanyEvents } from "./logCompanyEvent";

export type CommitShortlistResult =
  | { ok: false; code: "NO_OPEN_BOARD" }
  | {
      ok: true;
      picked: number;
      // Includes keptStarted.
      setAside: number;
      closed: number;
      // Titles of roles under a pass that were set aside instead of closed,
      // because the user had started applying to them.
      keptStarted: string[];
      // Companies a search's commit put on the watchlist. Empty on a company's
      // board, whose company is already there.
      addedCompanies: Array<{
        companyId: string;
        name: string;
        slug: string;
        sourceUrl: string | null;
      }>;
    };

export async function commitShortlist(args: {
  userId: string;
  scope: BoardScope;
}): Promise<CommitShortlistResult> {
  const { userId, scope } = args;
  // Every row on the board, including ones the user cleared to undecided —
  // those decide nothing but still need their placement wiped, or the board
  // reads as open after the commit.
  const rows = await prisma.jobInteraction.findMany({
    where: { userId, ...boardScopeWhere(scope), ...onBoardWhere() },
    select: {
      id: true,
      jobId: true,
      status: true,
      deferReason: true,
      jobSearchId: true,
      agentVerdict: true,
      agentReason: true,
      userVerdict: true,
      job: { select: { title: true, companyId: true } },
    },
  });
  if (rows.length === 0) return { ok: false, code: "NO_OPEN_BOARD" };

  const now = new Date();
  const eventItems: LogJobEventInput[] = [];
  // Rows already at their stance's target status get no event — just the
  // stance cleared (and the note refreshed), so a re-commit is idempotent.
  const noOpUpdates: Array<{
    id: string;
    data: Prisma.JobInteractionUncheckedUpdateInput;
  }> = [];
  const clearStance = {
    agentVerdict: null,
    userVerdict: null,
    placementVerdict: null,
    agentReason: null,
    // Cleared with the stance it qualifies: the round is over, so "which pass
    // ruled this out" is no longer a live proposal. A row that ends up CLOSED
    // keeps its closeReason/closeNote, which is the durable record.
    eliminatedBy: null,
    stanceAt: null,
  };

  let picked = 0;
  let setAside = 0;
  let closed = 0;
  const keptStarted: string[] = [];
  // Per company, what this commit decided there — the company feed's one row
  // each, and (on a search) which companies earn a watchlist entry.
  const tally = new Map<
    string,
    { picked: number; setAside: number; closed: number }
  >();
  const count = (
    row: (typeof rows)[number],
    outcome: "picked" | "setAside" | "closed",
  ) => {
    const companyId = row.job.companyId;
    if (!companyId) return;
    const t = tally.get(companyId) ?? { picked: 0, setAside: 0, closed: 0 };
    t[outcome]++;
    tally.set(companyId, t);
  };
  for (const row of rows) {
    // The role moved past the board while the round was open — applied to,
    // answered, interviewed, delisted. The stance was a proposal about a
    // decision that has since been made for real, so it is dropped rather than
    // acted on: honouring a stale `pick` here writes SHORTLISTED over an APPLIED
    // role, which is the board undoing what the user told Hank they'd done.
    // (CLOSED is deliberately not in this set — a mark on a filtered row is the
    // un-close, and `isStanceable` says so.)
    if (!isStanceable(row.status)) {
      noOpUpdates.push({ id: row.id, data: { ...clearStance } });
      continue;
    }
    // The user's override when they made one, otherwise Hank's proposal.
    const reason = row.agentReason;
    const stance = row.userVerdict ?? row.agentVerdict;
    // A started application is the one thing on a board that re-marking a row
    // can't restore: closed, the role leaves every pool that would surface it.
    // Set aside, it stays revivable and the draft is untouched.
    const keepStarted =
      stance === ProposedVerdict.PASS &&
      row.status === JobInteractionStatus.APPLYING;
    if (keepStarted) keptStarted.push(row.job.title);
    switch (keepStarted ? ProposedVerdict.BORDERLINE : stance) {
      case ProposedVerdict.PICK: {
        picked++;
        count(row, "picked");
        // APPLYING as well as SHORTLISTED: picking a role whose application is
        // already being written is agreement, not a fresh selection, and writing
        // SHORTLISTED over it would say "queued" about the one in progress.
        if (
          row.status === JobInteractionStatus.SHORTLISTED ||
          row.status === JobInteractionStatus.APPLYING
        ) {
          noOpUpdates.push({ id: row.id, data: { ...clearStance } });
        } else {
          eventItems.push({
            jobId: row.jobId,
            type: JobEventType.SHORTLISTED,
            occurredAt: now,
            notes: reason,
            jobInteractionUpdate: {
              status: JobInteractionStatus.SHORTLISTED,
              closeReason: null,
              closeNote: null,
              deferReason: null,
              deferNote: null,
            },
          });
        }
        break;
      }
      case ProposedVerdict.BORDERLINE: {
        setAside++;
        count(row, "setAside");
        if (
          row.status === JobInteractionStatus.DEFERRED &&
          row.deferReason === JobDeferReason.OUTRANKED
        ) {
          noOpUpdates.push({
            id: row.id,
            data: { ...clearStance, deferNote: reason },
          });
        } else {
          eventItems.push({
            jobId: row.jobId,
            type: JobEventType.DEFERRED,
            occurredAt: now,
            notes: reason,
            jobInteractionUpdate: {
              status: JobInteractionStatus.DEFERRED,
              deferReason: JobDeferReason.OUTRANKED,
              deferNote: reason,
              closeReason: null,
              closeNote: null,
            },
          });
        }
        break;
      }
      // Undecided (the user cleared it): decide nothing, just take it off the
      // board. It stays SCANNED and the next seed re-ranks it.
      case null: {
        noOpUpdates.push({ id: row.id, data: { ...clearStance } });
        break;
      }
      case ProposedVerdict.PASS: {
        closed++;
        count(row, "closed");
        if (row.status === JobInteractionStatus.CLOSED) {
          noOpUpdates.push({ id: row.id, data: { ...clearStance } });
        } else {
          eventItems.push({
            jobId: row.jobId,
            type: JobEventType.CLOSED,
            occurredAt: now,
            notes: reason,
            jobInteractionUpdate: {
              status: JobInteractionStatus.CLOSED,
              closeReason: JobCloseReason.NOT_A_MATCH,
              closeNote: reason,
              deferReason: null,
              deferNote: null,
            },
          });
        }
        break;
      }
    }
  }

  // The companies a search's commit keeps: behind a pick or a hold, and not on
  // the watchlist yet. Read before the transaction so it stays a fixed number
  // of statements.
  const companyIds = [...tally.keys()];
  const kept = companyIds.filter((id) => {
    const t = tally.get(id);
    return t && t.picked + t.setAside > 0;
  });
  const watched =
    scope.kind === "search" && kept.length > 0
      ? new Set(
          (
            await prisma.companyInteraction.findMany({
              where: { userId, companyId: { in: kept } },
              select: { companyId: true },
            })
          ).map((c) => c.companyId),
        )
      : new Set<string>();
  const toAdd =
    scope.kind === "search" ? kept.filter((id) => !watched.has(id)) : [];
  // The companies this commit decided something at, per scope: the one company,
  // or every kept one on a search. Picks there bump the company to APPLYING.
  const pickedAt =
    scope.kind === "company"
      ? picked > 0
        ? [scope.companyId]
        : []
      : kept.filter((id) => (tally.get(id)?.picked ?? 0) > 0);
  const searchIds = [
    ...new Set(rows.flatMap((r) => (r.jobSearchId ? [r.jobSearchId] : []))),
  ];

  // The whole commit — every event, every stance clear, and the company bump —
  // in one transaction at a constant statement count. A board can carry a
  // hundred rows; the stance clears differ per row, so they go through
  // bulkUpdate rather than a round trip each.
  const plan = await planJobEvents(userId, eventItems);
  await prisma.$transaction(async (tx) => {
    await plan.write(tx);
    await bulkUpdate(
      "JobInteraction",
      "id",
      noOpUpdates.map(({ id, data }) => ({
        key: id,
        patch: data as Partial<Database["JobInteraction"]>,
      })),
      tx,
    );
    if (scope.kind === "search") {
      // Off the search and onto each company's own board. Rows the commit
      // didn't reach (never read, so never on the board) stay with the search,
      // and the next one reads them first.
      await tx.jobInteraction.updateMany({
        where: { id: { in: rows.map((r) => r.id) } },
        data: { jobSearchId: null },
      });
      await tx.jobSearch.updateMany({
        where: { id: { in: searchIds }, userId },
        data: { settledAt: now },
      });
      // A pick means there is a role to work there; a hold alone means the
      // company is worth a look, which is where a new watchlist entry starts.
      if (toAdd.length > 0) {
        await tx.companyInteraction.createMany({
          data: toAdd.map((companyId) => ({
            userId,
            companyId,
            status: pickedAt.includes(companyId)
              ? CompanyStatus.APPLYING
              : CompanyStatus.NEW,
          })),
          skipDuplicates: true,
        });
      }
    }
    if (pickedAt.length > 0) {
      await tx.companyInteraction.updateMany({
        where: {
          userId,
          companyId: { in: pickedAt },
          status: {
            in: [
              CompanyStatus.NEW,
              CompanyStatus.READY,
              CompanyStatus.SHORTLISTING,
              CompanyStatus.CAUGHT_UP,
              CompanyStatus.IN_FLIGHT,
              CompanyStatus.IN_PROCESS,
            ],
          },
        },
        data: { status: CompanyStatus.APPLYING },
      });
    } else if (scope.kind === "company") {
      // Nothing picked, so there is nothing to work — but the board is settled
      // either way, and SHORTLISTING means "waiting on you". Land READY and let
      // the walkthrough's own tail decide whether this company is caught up.
      await tx.companyInteraction.updateMany({
        where: {
          userId,
          companyId: scope.companyId,
          status: CompanyStatus.SHORTLISTING,
        },
        data: { status: CompanyStatus.READY },
      });
    }
  });

  // One collapsed company-feed row per company decided. Best-effort — a feed
  // write must never unwind the commit.
  if (scope.kind === "company") {
    await logCompanyEvent({
      userId,
      companyId: scope.companyId,
      type: CompanyEventType.SHORTLIST_RAN,
      occurredAt: now,
      notes: `Shortlisted ${picked}, set aside ${setAside}, closed ${closed}`,
    });
  } else {
    // Only where the company is on the watchlist now: a company behind passes
    // alone has no feed to write to.
    await logCompanyEvents(
      kept.map((companyId) => {
        const t = tally.get(companyId) ?? { picked: 0, setAside: 0, closed: 0 };
        return {
          userId,
          companyId,
          type: CompanyEventType.SHORTLIST_RAN,
          occurredAt: now,
          notes: `From your role search: shortlisted ${t.picked}, set aside ${t.setAside}, closed ${t.closed}`,
        };
      }),
    );
  }

  const addedCompanies =
    toAdd.length > 0
      ? await prisma.company.findMany({
          where: { id: { in: toAdd } },
          select: { id: true, name: true, slug: true, sourceUrl: true },
        })
      : [];
  return {
    ok: true,
    picked,
    setAside,
    closed,
    keptStarted,
    addedCompanies: addedCompanies.map((c) => ({
      companyId: c.id,
      name: c.name,
      slug: c.slug,
      sourceUrl: c.sourceUrl,
    })),
  };
}
