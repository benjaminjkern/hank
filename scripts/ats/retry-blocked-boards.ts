// Re-try the companies that are already set aside as unreadable.
//
// Widening what we can read only helps companies scraped AFTER the change —
// the ones that already hit the wall are sitting at BLOCKED / CANNOT_SCRAPE and
// nothing re-examines them on its own (there's no scheduler, and the walkthrough
// only re-hunts a company the user revives by hand). This is the one-shot pass
// that reaches them.
//
// Three populations, because "unreadable" has three shapes and they need
// different work:
//   - HAS a url a WIRED provider owns → nothing is missing; the block is
//     usually stale. Re-test it and revive. Free. A board that reads but has
//     nothing posted counts: the revive's re-scrape lands it on caught up.
//   - HAS a url on file → the board is known, the READER was the missing piece.
//     Follow the page's own link to a wired board if it names one (free), else
//     probe it (free), then recon it (--recon). Whichever one reads it, the
//     company is revived.
//   - NO url on file → the hunt itself gave up, before recon existed. Re-run the
//     hunt, which now escalates to recon on the careers page it got furthest
//     with. Costs an LLM call by construction, so it needs --recon too. The
//     hunt is told what earlier looks found, so it stays on the same company.
//     A hunt that lands on a board another company row already holds merges
//     the two, and the revive follows the row that is left.
//
// HITS PROD. Dry-run by default; --apply is what writes. Read the plan it
// prints before you pass it.
//
//   pnpm tsx scripts/ats/retry-blocked-boards.ts                # dry run, probe only
//   pnpm tsx scripts/ats/retry-blocked-boards.ts --recon        # dry run, probe + recon
//   pnpm tsx scripts/ats/retry-blocked-boards.ts --recon --apply
//   pnpm tsx scripts/ats/retry-blocked-boards.ts --limit 5 --apply
//   pnpm tsx scripts/ats/retry-blocked-boards.ts --recon --apply --after "Arccos Golf"
//     ^ picks up a run that was cut short: companies are worked in name order,
//       so pass the last name the interrupted run printed.
//   pnpm tsx scripts/ats/retry-blocked-boards.ts --recon --apply --force-recon
//     ^ after a fix to the reader/recon code: ignores the 14-day cooldown that
//       would otherwise skip every board a previous run already gave up on.

import "dotenv/config";

import { prisma } from "../../src/server/db/prisma";
import { reviveCompany } from "../../src/server/entities/companies/resumeCompany";
import { saveCompanyBoardReader } from "../../src/server/entities/companies/saveCompanyBoardReader";
import { updateCompanyFields } from "../../src/server/entities/companies/updateCompany";
import {
  BoardReaderOrigin,
  CompanyBlockReason,
  CompanyStatus,
} from "../../src/server/generated/prisma/client";
import { testScrape } from "../../src/server/platform/scrape";
import { detectAts } from "../../src/server/platform/scrape/ats";
import { MIN_REAL_JOBS } from "../../src/server/platform/scrape/ats/shared";
import { probeGenericBoard } from "../../src/server/platform/scrape/generic/genericProbe";
import { verifyBoardIdentity } from "../../src/server/platform/scrape/recipe/verifyBoardIdentity";
import { resolveBoardFromCareersPage } from "../../src/server/platform/scrape/resolveBoardFromCareersPage";
import { runEnrichCompanies } from "../../src/server/procedures/registry/enrichCompanies";
import { runReconBoard } from "../../src/server/procedures/registry/reconBoard";

const APPLY = process.argv.includes("--apply");
const WITH_RECON = process.argv.includes("--recon");
// Recon remembers a failure for 14 days so a dead board isn't re-bought on
// every staleness tick. That cooldown also silently no-ops a re-run after a
// FIX, which is the one time you do want the work redone.
const FORCE_RECON = process.argv.includes("--force-recon");
const LIMIT =
  Number(process.argv[process.argv.indexOf("--limit") + 1] || "0") || 0;
const AFTER = process.argv.includes("--after")
  ? process.argv[process.argv.indexOf("--after") + 1]
  : undefined;

type Outcome =
  | { kind: "wired"; jobs: number; sampled: boolean; provider: string }
  | { kind: "quiet"; jobs: number; provider: string }
  // The URL on file is the company's careers page, and it names a wired board.
  | {
      kind: "linked";
      jobs: number;
      sampled: boolean;
      provider: string;
      boardUrl: string;
    }
  // The board didn't answer this minute. Says nothing about whether it reads.
  | { kind: "unreachable"; detail: string }
  | { kind: "probe"; jobs: number; family: string; technique: string }
  | { kind: "recon"; jobs: number; note: string }
  | { kind: "rehunt"; sourceUrl: string; merged: boolean }
  | { kind: "needs_browser"; note: string }
  | { kind: "miss"; detail: string }
  | { kind: "skipped"; why: string };

async function main() {
  // Both populations, in one pass. Which branch a company takes is decided per
  // row by whether it has a url — see the header.
  const rows = await prisma.companyInteraction.findMany({
    where: {
      status: CompanyStatus.BLOCKED,
      blockReason: {
        in: [CompanyBlockReason.CANNOT_SCRAPE, CompanyBlockReason.AUTH_WALLED],
      },
      // Compared by the database, so it agrees with the ordering below.
      ...(AFTER ? { company: { name: { gt: AFTER } } } : {}),
    },
    orderBy: { company: { name: "asc" } },
    select: {
      userId: true,
      blockNote: true,
      company: {
        select: {
          id: true,
          name: true,
          slug: true,
          sourceUrl: true,
          description: true,
          boardReader: { select: { sourceUrl: true } },
        },
      },
    },
  });

  // One entry per COMPANY, not per watchlist row. A board is global, so
  // hunting and reconning it is global work — with several users on one
  // watchlist the same company otherwise gets the whole expensive chain run
  // once per user. Reviving stays per-user, so every affected row is kept.
  const byCompany = new Map<
    string,
    {
      company: (typeof rows)[number]["company"];
      userIds: string[];
      blockNote: string | null;
    }
  >();
  for (const row of rows) {
    const entry = byCompany.get(row.company.id);
    if (entry) entry.userIds.push(row.userId);
    else
      byCompany.set(row.company.id, {
        company: row.company,
        userIds: [row.userId],
        blockNote: row.blockNote,
      });
  }
  const blocked = [...byCompany.values()].slice(
    0,
    LIMIT > 0 ? LIMIT : undefined,
  );
  const urlless = blocked.filter((b) => !b.company.sourceUrl).length;
  const sharedRows =
    blocked.reduce((count, entry) => count + entry.userIds.length, 0) -
    blocked.length;

  console.log(
    `\n${blocked.length} blocked compan${blocked.length === 1 ? "y" : "ies"}` +
      ` (${blocked.length - urlless} with a URL on file, ${urlless} without)` +
      (sharedRows > 0
        ? `\n${sharedRows} extra watchlist row${sharedRows === 1 ? "" : "s"} share these companies — each board is worked once, every row revived`
        : "") +
      `\nmode: ${APPLY ? "APPLY (writes)" : "dry run"}${WITH_RECON ? " + recon" : " (probe only)"}` +
      `${FORCE_RECON ? " + force (ignoring cooldown)" : ""}` +
      `${AFTER ? `\nresuming after "${AFTER}"` : ""}\n`,
  );
  if (urlless > 0 && !WITH_RECON) {
    console.log(
      `NOTE: the ${urlless} without a URL need the hunt re-run, which costs an LLM call.\n` +
        `      Pass --recon to include them.\n`,
    );
  }

  let readable = 0;
  let unreachable = 0;
  for (const entry of blocked) {
    const { company, userIds } = entry;

    const outcome = await tryCompany({
      companyId: company.id,
      companyName: company.name,
      companySlug: company.slug,
      knownSoFar: knownSoFar(entry),
      // The board work is global; `userIds[0]` only decides whose credential
      // pays for the LLM call and whose memory a hunt writes to.
      userId: userIds[0],
      userIds,
      url: company.sourceUrl,
    });
    if (outcome.kind === "unreachable") unreachable++;
    if (
      outcome.kind === "wired" ||
      outcome.kind === "quiet" ||
      outcome.kind === "linked" ||
      outcome.kind === "probe" ||
      outcome.kind === "recon" ||
      outcome.kind === "rehunt"
    ) {
      readable++;
    }
    console.log(
      `${company.name.padEnd(28)}${userIds.length > 1 ? ` (${userIds.length} users)` : ""} ${describe(outcome)}`,
    );
  }

  console.log(
    `\n${readable}/${blocked.length} now readable.` +
      (unreachable > 0
        ? ` ${unreachable} didn't answer — run again later for those.`
        : "") +
      (APPLY
        ? " All of them are revived, and any board or reader found along the way is saved.\n"
        : " Nothing written. Re-run with --apply to revive and save the readers.\n"),
  );
  await prisma.$disconnect();
}

// What earlier looks at this company already established. A re-hunt handed
// only the name can settle on a different company that shares it; the page an
// earlier look reached and what it reported say which one is meant.
function knownSoFar(entry: {
  company: {
    description: string | null;
    boardReader: { sourceUrl: string } | null;
  };
  blockNote: string | null;
}): string | undefined {
  const { description, boardReader } = entry.company;
  const lines = [
    description ? `On file about them: ${description}` : null,
    boardReader
      ? `An earlier look for their openings got as far as ${boardReader.sourceUrl} and could not read them from it.`
      : null,
    entry.blockNote ? `What that look reported: ${entry.blockNote}` : null,
  ].filter((line) => line !== null);
  return lines.length > 0 ? lines.join("\n") : undefined;
}

async function tryCompany(args: {
  companyId: string;
  companyName: string;
  companySlug: string;
  knownSoFar: string | undefined;
  userId: string;
  // Everyone watching this company. The board is read once; the set-aside is
  // per-user, so every one of them gets cleared.
  userIds: string[];
  url: string | null;
}): Promise<Outcome> {
  // The cooldown lives on the reader row, and the hunt path reaches recon
  // through enrichOne, which (rightly) never forces. Clearing the anchor is how
  // an operator says "redo this" without threading a force flag down a chain
  // that should not have one.
  if (FORCE_RECON && APPLY) {
    await prisma.boardReader.updateMany({
      where: { companies: { some: { id: args.companyId } } },
      data: { reconnedAt: null },
    });
  }

  // No board on file at all: the HUNT is what failed, so re-run it. It now
  // escalates to recon against the careers page it gets furthest with, which is
  // the only way this class of company is reachable — nothing downstream can
  // help a company that never got a sourceUrl.
  if (!args.url) return await rehunt(args, "no URL on file");

  // A wired provider owns this URL, so a learned reader is not what's missing —
  // and probing it anyway would paper over the real problem with a worse
  // reader. Ask the provider instead. Most of these turn out to read fine
  // today: the block is left over from a transient failure and nothing since
  // has re-examined it, which is the cheapest fix available here.
  if (detectAts(args.url)) {
    const check = await testScrape(args.url);
    if (check.ok) {
      if (APPLY) await reviveAll(args);
      return check.jobCount >= MIN_REAL_JOBS
        ? {
            kind: "wired",
            jobs: check.jobCount,
            sampled: check.truncatedAt != null,
            provider: check.provider,
          }
        : { kind: "quiet", jobs: check.jobCount, provider: check.provider };
    }
    if (check.transient) {
      return { kind: "unreachable", detail: check.error.slice(0, 90) };
    }
    // The provider is wired but the board genuinely doesn't answer — a moved
    // board needs a fresh hunt, everything else is a real provider-level
    // problem this script shouldn't paper over.
    if (/404|not found|no job board named/i.test(check.error)) {
      return await rehunt(args, "the board on file is gone");
    }
    return {
      kind: "skipped",
      why: `wired provider, still failing: ${check.error.slice(0, 90)}`,
    };
  }

  // The URL on file is a page rather than a board, and a careers page usually
  // names the board behind it. A wired provider reads that board far better
  // than anything inferred from the page, so it is asked first.
  const resolved = await resolveBoardFromCareersPage(args.url);
  if (resolved.ok && resolved.board.provider !== "recipe") {
    const { boardUrl, provider, jobCount, truncatedAt } = resolved.board;
    const holder = await prisma.company.findUnique({
      where: { sourceUrl: boardUrl },
      select: { id: true, name: true },
    });
    if (holder && holder.id !== args.companyId) {
      return {
        kind: "skipped",
        why: `its careers page points at ${boardUrl}, which "${holder.name}" already holds — merge the two by hand`,
      };
    }
    if (APPLY) {
      await updateCompanyFields({
        companyId: args.companyId,
        patch: { url: boardUrl },
      });
      await reviveAll(args);
    }
    return {
      kind: "linked",
      jobs: jobCount,
      sampled: truncatedAt != null,
      provider,
      boardUrl,
    };
  }

  const probed = await probeGenericBoard(args.url, {
    companyName: args.companyName,
  });
  if (probed.ok) {
    const sampleJobUrls = probed.data.jobs.slice(0, 5).map((j) => j.sourceUrl);
    if (APPLY) {
      await saveCompanyBoardReader({
        companyId: args.companyId,
        sourceUrl: args.url,
        recipe: probed.recipe,
        origin: BoardReaderOrigin.PROBE,
        sampleJobUrls,
      });
    }
    // The save refuses a board that isn't this company's and stores the
    // refusal; asking the same question here is what keeps the report honest
    // in a dry run too.
    const identity = await verifyBoardIdentity({
      companyName: args.companyName,
      boardUrl: args.url,
      sampleJobUrls,
    });
    if (!identity.ok) {
      return {
        kind: "miss",
        detail: `the probe read ${probed.data.jobs.length} postings, but not this company's — ${identity.reason}`,
      };
    }
    // A reader is on file now, so the set-aside says something untrue.
    if (APPLY) await reviveAll(args);
    return {
      kind: "probe",
      jobs: probed.data.jobs.length,
      family: probed.recipe.familyKey ?? "-",
      technique: probed.technique,
    };
  }

  if (!resolved.ok && resolved.transient) {
    return { kind: "unreachable", detail: resolved.reason.slice(0, 90) };
  }
  if (!WITH_RECON) {
    return { kind: "miss", detail: probed.tried.join(" | ") };
  }
  // Recon WRITES its verdict row (that's how the cooldown works), so it only
  // runs under --apply. A dry run reports what it would have cost instead.
  if (!APPLY) {
    return {
      kind: "skipped",
      why: "recon needs --apply (it persists a verdict)",
    };
  }

  const recon = await runReconBoard({
    userId: args.userId,
    companyId: args.companyId,
    companyName: args.companyName,
    sourceUrl: args.url,
    probeTried: probed.tried,
    // The operator asked for this pass explicitly; the cooldown exists to stop
    // automatic re-attempts, not deliberate ones.
    force: true,
  });
  switch (recon.kind) {
    case "learned":
      await reviveAll(args);
      return { kind: "recon", jobs: recon.jobCount, note: recon.note };
    case "needs_browser":
      return { kind: "needs_browser", note: recon.note };
    case "needs_auth":
    case "exhausted":
      return { kind: "miss", detail: recon.note };
    case "skipped":
      return { kind: "skipped", why: recon.why };
  }
}

async function reviveAll(args: {
  companyId: string;
  userIds: string[];
}): Promise<void> {
  for (const userId of args.userIds) {
    await reviveCompany({ userId, companyId: args.companyId });
  }
}

// Revive after a hunt, which can end on a different company row than it
// started on: one that already held the board it found. A watcher who was
// already on that row has the entry they had there, and it is revived only if
// it too is set aside as unreadable.
async function reviveSetAside(args: {
  companyId: string;
  userIds: string[];
}): Promise<void> {
  const setAside = await prisma.companyInteraction.findMany({
    where: {
      companyId: args.companyId,
      userId: { in: args.userIds },
      status: CompanyStatus.BLOCKED,
      blockReason: {
        in: [CompanyBlockReason.CANNOT_SCRAPE, CompanyBlockReason.AUTH_WALLED],
      },
    },
    select: { userId: true },
  });
  await reviveAll({
    companyId: args.companyId,
    userIds: setAside.map((entry) => entry.userId),
  });
}

// Re-run the URL hunt for a company with no board on file, or one whose board
// is gone. `force` because basicInfoHuntedAt is already stamped from the failed
// hunt — without it the chain would skip straight past.
async function rehunt(
  args: {
    companyId: string;
    companyName: string;
    companySlug: string;
    knownSoFar: string | undefined;
    userId: string;
    userIds: string[];
  },
  why: string,
): Promise<Outcome> {
  if (!WITH_RECON) {
    return { kind: "skipped", why: `${why} — needs --recon to re-hunt` };
  }
  if (!APPLY) {
    return {
      kind: "skipped",
      why: `${why} — re-hunt writes, so it needs --apply`,
    };
  }

  const session = await prisma.chatSession.findFirst({
    where: { userId: args.userId, endedAt: null },
    orderBy: { startedAt: "desc" },
    select: { id: true },
  });
  if (!session) return { kind: "skipped", why: "no active ChatSession" };

  const result = await runEnrichCompanies({
    userId: args.userId,
    sessionId: session.id,
    force: true,
    companies: [
      {
        companyId: args.companyId,
        slug: args.companySlug,
        name: args.companyName,
        context: args.knownSoFar,
      },
    ],
  });

  const hunted = result.results[0];
  const outcome = hunted?.outcome;
  if (hunted && outcome?.kind === "enriched" && outcome.sourceUrl) {
    // The hunt (or the recon behind it) landed a board. Clear the set-aside —
    // leaving it BLOCKED with a working URL would be a lie the user has to
    // undo by hand.
    await reviveSetAside({
      companyId: hunted.companyId,
      userIds: args.userIds,
    });
    return {
      kind: "rehunt",
      sourceUrl: outcome.sourceUrl,
      merged: outcome.mergedIntoExisting !== null,
    };
  }
  return {
    kind: "miss",
    detail:
      outcome?.kind === "cannot_scrape" || outcome?.kind === "no_board"
        ? `${outcome.kind}: ${outcome.reason}`
        : `re-hunt returned ${outcome?.kind ?? "nothing"}`,
  };
}

function describe(o: Outcome): string {
  switch (o.kind) {
    case "wired":
      return `READABLE (${o.provider}) — ${o.sampled ? `${o.jobs}+` : o.jobs} jobs; the block was stale${APPLY ? ", company revived" : ""}`;
    case "quiet":
      return `READABLE (${o.provider}) — board answers with ${o.jobs} posting${o.jobs === 1 ? "" : "s"}; ${APPLY ? "company revived, and its" : "a revive's"} re-scrape lands it on caught up`;
    case "linked":
      return `READABLE (${o.provider}) — its careers page points at ${o.boardUrl}, ${o.sampled ? `${o.jobs}+` : o.jobs} jobs${APPLY ? "; board saved, company revived" : ""}`;
    case "unreachable":
      return `no answer right now — ${o.detail}`;
    case "probe":
      return `READABLE (probe) — ${o.jobs} jobs via ${o.technique} [${o.family}]${APPLY ? "; reader saved, company revived" : ""}`;
    case "recon":
      return `READABLE (recon) — ${o.jobs} jobs; reader saved, company revived. ${o.note}`;
    case "rehunt":
      return `READABLE (re-hunt) — board found at ${o.sourceUrl}${o.merged ? ", which another company row already held; the two are merged" : ""}; company revived`;
    case "needs_browser":
      return `needs a browser — ${o.note}`;
    case "miss":
      return `still unreadable — ${o.detail}`;
    case "skipped":
      return `skipped — ${o.why}`;
  }
}

void main();
