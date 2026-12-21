// Prove that a board the hunt named actually reads — before it becomes the
// company's board, rather than at the first sync after.
//
// What the hunt hands over is a claim about one URL, and a claim is all it is:
// the URL can be one it never tested, the careers page in front of the board
// instead of the board, a shared board full of other employers' roles, or a
// page nothing can read. Reading it here settles which, with the readers a
// sync would use, cheapest first:
//
//   a wired board  → its own reader, sampled. Nothing else is tried: a board
//                    we already have a reader for that comes back empty has no
//                    better plan to be worked out.
//   anything else  → the plan this company already reads that board with, then
//                    the wired board the page itself points at, then the
//                    deterministic probe, and only then recon — the one step
//                    that costs an LLM call.
//
// Nothing here writes the company's board. A plan the probe inferred is handed
// back for the caller to save once the company row is settled, because the
// commit can end on a different row than it started on.

import { prisma } from "@/server/db/prisma";
import type { RunContext } from "@/server/platform/runContext";
import { testScrape } from "@/server/platform/scrape";
import { detectAts } from "@/server/platform/scrape/ats";
import { MIN_REAL_JOBS } from "@/server/platform/scrape/ats/shared";
import { probeGenericBoard } from "@/server/platform/scrape/generic/genericProbe";
import { boardMatchKey } from "@/server/platform/scrape/recipe/matchKey";
import { runBoardRecipe } from "@/server/platform/scrape/recipe/runRecipe";
import type { BoardRecipe } from "@/server/platform/scrape/recipe/types";
import { verifyBoardIdentity } from "@/server/platform/scrape/recipe/verifyBoardIdentity";
import { resolveBoardFromCareersPage } from "@/server/platform/scrape/resolveBoardFromCareersPage";
import { withScrapeSignal } from "@/server/platform/scrape/scrapeSignal";
import { runReconBoard } from "@/server/procedures/registry/reconBoard";

// A plan the probe worked out while proving the board reads, with the postings
// its identity was checked against.
export type LearnedReader = { recipe: BoardRecipe; sampleJobUrls: string[] };

export type HuntedBoardRead =
  // `sourceUrl` is the board to store, which is not always the URL that was
  // named: one posting, an embed, or the careers page in front of a board all
  // resolve to the board itself.
  | { kind: "reads"; sourceUrl: string; learnedReader: LearnedReader | null }
  // The read couldn't happen this minute — a rate limit, a timeout, a crashed
  // recon. It says nothing about the board, so nothing may be concluded from it.
  | { kind: "unreachable"; error: string }
  | { kind: "unreadable" };

export async function readHuntedBoard(
  args: RunContext & {
    companyId: string;
    // The name the company will carry if this board is committed, which is the
    // name a learned reader has to be this company's under.
    companyName: string;
    boardUrl: string;
    // The hunt confirmed from the company's own site that this is their board
    // and that it is quiet, so reading it at all is the proof. Every other
    // claim has to show real postings.
    quietIsEnough: boolean;
    // An explicit re-enrich: recon runs even inside its cooldown.
    force?: boolean;
  },
): Promise<HuntedBoardRead> {
  const { companyId, companyName, boardUrl, quietIsEnough, force, ...ctx } =
    args;
  const reads = (sourceUrl: string): HuntedBoardRead => ({
    kind: "reads",
    sourceUrl,
    learnedReader: null,
  });

  if (detectAts(boardUrl)) {
    const read = await reading(ctx.signal, () => testScrape(boardUrl));
    if (!read.ok) {
      return read.transient
        ? { kind: "unreachable", error: read.error }
        : { kind: "unreadable" };
    }
    return quietIsEnough || read.jobCount >= MIN_REAL_JOBS
      ? reads(read.boardUrl)
      : { kind: "unreadable" };
  }

  const ownPlan = await loadOwnPlan(companyId, boardUrl);
  if (ownPlan) {
    const run = await reading(ctx.signal, () =>
      runBoardRecipe(ownPlan, { boardUrl, companyName, sample: true }),
    );
    if (run.ok && run.data.jobs.length >= MIN_REAL_JOBS) return reads(boardUrl);
    if (!run.ok && run.kind === "transient") {
      return { kind: "unreachable", error: run.error };
    }
  }

  // The careers page in front of a board we have a reader for. Storing the
  // board rather than the page is what lets every later sync use that reader.
  const behindPage = await reading(ctx.signal, () =>
    resolveBoardFromCareersPage(boardUrl, { inferFromPage: false }),
  );
  if (behindPage.ok) return reads(behindPage.board.boardUrl);
  if (quietIsEnough && behindPage.quietBoards.length === 1) {
    return reads(behindPage.quietBoards[0].boardUrl);
  }
  if (behindPage.transient) {
    return { kind: "unreachable", error: behindPage.reason };
  }

  const probed = await reading(ctx.signal, () =>
    probeGenericBoard(boardUrl, { companyName }),
  );
  if (probed.ok && probed.data.jobs.length >= MIN_REAL_JOBS) {
    const sampleJobUrls = probed.data.jobs.slice(0, 5).map((j) => j.sourceUrl);
    // The rule the reader store enforces on save, asked before the commit so
    // that a board it would refuse never becomes the company's board at all.
    const identity = await reading(ctx.signal, () =>
      verifyBoardIdentity({ companyName, boardUrl, sampleJobUrls }),
    );
    return identity.ok
      ? {
          kind: "reads",
          sourceUrl: boardUrl,
          learnedReader: { recipe: probed.recipe, sampleJobUrls },
        }
      : { kind: "unreadable" };
  }

  // Recon saves what it learns against the company itself, so a board it
  // proves readable needs nothing handed back.
  const recon = await runReconBoard({
    ...ctx,
    companyId,
    companyName,
    sourceUrl: boardUrl,
    probeTried: probed.ok ? [] : probed.tried,
    ...(force ? { force } : {}),
  });
  if (recon.kind === "learned") return reads(boardUrl);
  if (recon.kind === "skipped" && recon.why === "failed") {
    return {
      kind: "unreachable",
      error: "working out how to read their site didn't finish",
    };
  }
  return { kind: "unreadable" };
}

// A read the user stopped comes back shaped like a failed one, and a failed
// read sets a company aside. The signal is the authority on which it was.
async function reading<T>(
  signal: AbortSignal | undefined,
  read: () => Promise<T>,
): Promise<T> {
  const result = await withScrapeSignal(signal, read);
  signal?.throwIfAborted();
  return result;
}

// The plan this company already reads this board with. Only its own: a plan on
// file under the same key for another company was checked against that
// company's name, not this one's.
async function loadOwnPlan(
  companyId: string,
  boardUrl: string,
): Promise<BoardRecipe | null> {
  const row = await prisma.company.findUnique({
    where: { id: companyId },
    select: {
      boardReader: {
        select: { matchKey: true, recipe: true, health: true },
      },
    },
  });
  const reader = row?.boardReader;
  if (!reader || reader.health === "QUARANTINED") return null;
  if (reader.matchKey !== boardMatchKey(boardUrl)) return null;
  return (reader.recipe as BoardRecipe | null) ?? null;
}
