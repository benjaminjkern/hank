// Enrich ONE company — the unit the batch fans out over.
//
// "Enriched" is an IDENTITY fact and nothing more: who this company is
// (canonical name + description), where their board lives (sourceUrl), and
// whether the logo we'd render is really theirs. Both flags are global,
// user-independent Company columns, so a second user adding the same company
// reuses the work.
//
// This chain pulls NO roles in: it doesn't upsert jobs, prescan, or land a
// working status — that is a separate step that runs AFTER a company is
// enriched (`scrape_jobs_for_company`, or the walkthrough on entry). Folding
// them together is what made five near-identical enrich paths drift apart.
// What it does do is READ the board it is about to commit (readHuntedBoard),
// because "where their board lives" is only a fact once something has read it.

import { prisma } from "@/server/db/prisma";
import { saveCompanyBoardReader } from "@/server/entities/companies/saveCompanyBoardReader";
import {
  BoardReaderOrigin,
  CompanyBlockReason,
} from "@/server/generated/prisma/client";
import type { RunContext } from "@/server/platform/runContext";
import { runVerifyCompanyLogo } from "@/server/procedures/registry/verifyCompanyLogo";
import { runSubAgent } from "@/server/subagents/lib/runSubAgent";
import { companyBasicInfoSubAgent } from "@/server/subagents/registry/companyBasicInfo";
import type { LogoVerifierResult } from "@/server/subagents/registry/logoVerifier";
import { companyLogoUrl } from "@/shared/companyLogo";
import { isUserAbortError } from "@/shared/utils/abort";

import { applyLogoVerdict } from "./applyLogoVerdict";
import { commitHuntedUrl, type CommittedCompany } from "./commitHuntedUrl";
import { readHuntedBoard, type LearnedReader } from "./readHuntedBoard";
import { beginHunting, clearHunting, markBlocked } from "./statusWrites";

import type { CompanyEnrichResult, CompanyToEnrich } from "./types";

export type EnrichOneArgs = RunContext & {
  sessionId: string;
  force?: boolean;
};

export async function enrichOne(
  company: CompanyToEnrich,
  args: EnrichOneArgs,
): Promise<CompanyEnrichResult> {
  const row = await prisma.company.findUnique({
    where: { id: company.companyId },
    select: {
      name: true,
      slug: true,
      sourceUrl: true,
      logoUrl: true,
      basicInfoHuntedAt: true,
      logoVerifiedAt: true,
    },
  });
  if (!row) {
    return {
      companyId: company.companyId,
      name: company.name,
      outcome: { kind: "not_found" },
    };
  }

  // Nothing to do is the COMMON case: the walkthrough runs this on every
  // company-arm entry as a backfill, so an already-enriched company must cost
  // one read and zero writes — not a "Scanning…" badge that flickers on and off.
  const willHunt =
    Boolean(company.resolved) || args.force || !row.basicInfoHuntedAt;
  const willVerifyLogo = args.force || !row.logoVerifiedAt;
  if (!willHunt && !willVerifyLogo) {
    return {
      companyId: company.companyId,
      name: row.name,
      outcome: { kind: "already_enriched" },
    };
  }

  // Brackets the whole chain so the "Scanning…" badge covers the logo pass too.
  // Cleared against the id we STAMPED — after a merge that row is gone and the
  // clear no-ops, which is why it must not chase the new id.
  await beginHunting(company.companyId);
  try {
    return await runChain(company, row, args);
  } finally {
    await clearHunting(company.companyId);
  }
}

type CompanyRow = {
  name: string;
  slug: string;
  sourceUrl: string | null;
  logoUrl: string | null;
  basicInfoHuntedAt: Date | null;
  logoVerifiedAt: Date | null;
};

async function runChain(
  company: CompanyToEnrich,
  row: CompanyRow,
  args: EnrichOneArgs,
): Promise<CompanyEnrichResult> {
  let companyId = company.companyId;
  let name = row.name;
  let sourceUrl = row.sourceUrl;
  let logoUrl = row.logoUrl;
  let logoVerifiedAt = row.logoVerifiedAt;
  let mergedIntoExisting: CommittedCompany["mergedIntoExisting"] = null;
  let hunted = false;

  // ── Identity: adopt a picked URL, or hunt for one. ──
  // `force` short-circuits the flag rather than clearing it — the chain re-stamps
  // both flags on the way through, so nulling them first would only widen the
  // window where a concurrent reader sees an un-enriched company.
  if (company.resolved || args.force || !row.basicInfoHuntedAt) {
    const huntResult = await hunt(company, row, args);
    if (!huntResult.ok) return huntResult.result;

    const committed = await commitHuntedUrl({
      userId: args.userId,
      companyId,
      currentSlug: row.slug,
      found: huntResult.found,
    });
    companyId = committed.companyId;
    name = committed.canonicalName;
    sourceUrl = committed.sourceUrl;
    logoUrl = committed.logoUrl;
    logoVerifiedAt = committed.logoVerifiedAt;
    mergedIntoExisting = committed.mergedIntoExisting;
    hunted = true;

    // The plan that proved the board reads is worth keeping: the first sync
    // becomes one fetch instead of the whole discovery fan-out. Not after a
    // merge — the row that already held the board has its own reader. Losing
    // the save loses only that shortcut, so it never fails the chain.
    if (huntResult.learnedReader && !mergedIntoExisting) {
      try {
        await saveCompanyBoardReader({
          companyId,
          sourceUrl: committed.sourceUrl,
          recipe: huntResult.learnedReader.recipe,
          origin: BoardReaderOrigin.PROBE,
          sampleJobUrls: huntResult.learnedReader.sampleJobUrls,
        });
      } catch (err) {
        console.warn(`[enrichCompanies] reader save failed for ${name}:`, err);
      }
    }
  }

  // ── Logo: is the mark we'd render actually theirs? ──
  // Errors are swallowed and the verdict is stamped either way: "verified" means
  // the check RAN, so a company with no derivable logo doesn't re-check forever.
  // Cut off by an abort, it didn't, and is left for the next time.
  let logoVerified = false;
  if (args.force || !logoVerifiedAt) {
    const candidate = companyLogoUrl(sourceUrl, logoUrl);
    let verdict: LogoVerifierResult | null = null;
    let cutOff = false;
    if (candidate.length > 0) {
      try {
        verdict = await runVerifyCompanyLogo({
          ...args,
          companyName: name,
          candidateLogoUrl: candidate,
          companyId,
        });
      } catch (err) {
        cutOff = isUserAbortError(err);
        if (!cutOff) {
          console.warn(
            `[enrichCompanies] logo verify failed for ${name}:`,
            err,
          );
        }
      }
    }
    if (!cutOff) {
      await applyLogoVerdict({ companyId, verdict });
      logoVerified = true;
    }
  }

  return {
    companyId,
    name,
    outcome:
      hunted || logoVerified
        ? {
            kind: "enriched",
            hunted,
            logoVerified,
            sourceUrl,
            mergedIntoExisting,
          }
        : { kind: "already_enriched" },
  };
}

type HuntFound = {
  canonicalName: string;
  sourceUrl: string;
  shortDescription: string;
  longNotes?: string | null;
};

type Hunted =
  | { ok: true; found: HuntFound; learnedReader: LearnedReader | null }
  | { ok: false; result: CompanyEnrichResult };

// What the hunter — or the user's pick between two same-named companies — says
// about ONE url. None of it is committed on say-so: reading that URL is what
// turns it into a board, and the claim decides what the read has to show.
type BoardClaim = {
  // Null when the hunt gave up without a page worth trying.
  boardUrl: string | null;
  // Who the company is, which rides along whatever the read finds. A blank
  // description is honest when the hunt never worked it out; a later enrich
  // fills it.
  identity: Omit<HuntFound, "sourceUrl">;
  // The company's own site led to this board and it is quiet, so reading it at
  // all is the proof. Any other claim has to show real postings — a board the
  // hunt reported working, or gave up on, is held to the same bar.
  quietIsEnough: boolean;
  // What a board that couldn't be reached this minute means for the claim.
  //   "commit": it is of a WORKING board, checked a moment ago by the hunt's
  //     own tool, and a bad minute neither confirms nor refutes that.
  //   "retry": the read is the only evidence there is — a quiet board, or one
  //     the hunt gave up on — so without it the row is left exactly as a failed
  //     lookup leaves it and the next try is clean.
  ifUnreachable: "commit" | "retry";
  // Shown to the user as why the company is set aside when nothing reads it.
  unreadableNote: string;
};

const FOUND_BUT_UNREADABLE =
  "I found their careers page but couldn't read any openings off it.";

// Work out where the company's board is. Either yields the payload to commit,
// or ends the chain — the outcomes with nothing to commit differ in who cleans
// up after them.
async function hunt(
  company: CompanyToEnrich,
  row: CompanyRow,
  args: EnrichOneArgs,
): Promise<Hunted> {
  const stop = (outcome: CompanyEnrichResult["outcome"]): Hunted => ({
    ok: false,
    result: { companyId: company.companyId, name: row.name, outcome },
  });

  if (company.resolved) {
    const { sourceUrl, ...identity } = company.resolved;
    return await settleClaim(company, row, args, {
      boardUrl: sourceUrl,
      identity,
      quietIsEnough: false,
      ifUnreachable: "commit",
      unreadableNote: FOUND_BUT_UNREADABLE,
    });
  }

  const hunter = await runSubAgent(
    companyBasicInfoSubAgent,
    {
      companyName: row.name,
      extraContext: company.context,
      // A link on a row nobody has looked up yet was given to us: by the user,
      // or by the posting the company was found through. Once a lookup has run
      // the link on file is its own answer, and a forced redo is asked for
      // because that answer looks wrong — so it isn't handed back as a lead.
      candidateUrl:
        company.candidateUrl ??
        (row.basicInfoHuntedAt ? undefined : (row.sourceUrl ?? undefined)),
    },
    args,
  );

  // Transient (API error / timeout / turn exhaustion) — leave the row alone so a
  // retry is a retry, not a revive.
  if (!hunter.ok) return stop({ kind: "hunter_failed", error: hunter.error });
  const output = hunter.output;

  // Needs a human: guessing which of several real companies was meant is the
  // exact bug this outcome exists to prevent. No status write — the caller has
  // the context to know whether it can ask.
  if (output.outcome === "ambiguous") {
    return stop({ kind: "ambiguous", candidates: output.candidates });
  }

  // Nothing to read, so nothing to check and nothing for recon to work out.
  if (output.outcome === "no_board") {
    await markBlocked({
      companyId: company.companyId,
      userId: args.userId,
      blockReason: output.parentCompany
        ? CompanyBlockReason.NO_OWN_BOARD
        : CompanyBlockReason.NO_PUBLIC_BOARD,
      blockNote: output.parentCompany
        ? `Their roles are posted by ${output.parentCompany}. ${output.reason}`
        : output.reason,
    });
    return stop({
      kind: "no_board",
      reason: output.reason,
      parentCompany: output.parentCompany,
    });
  }

  if (output.outcome === "cannot_scrape") {
    // The page it got furthest with is the ONLY moment recon can reach a
    // company whose board nothing recognizes: giving up here writes no
    // sourceUrl, and every later escalation is keyed on having one.
    return await settleClaim(company, row, args, {
      boardUrl: output.bestCandidateUrl,
      identity: {
        canonicalName: output.canonicalName ?? row.name,
        shortDescription: output.shortDescription ?? "",
        longNotes: output.longNotes,
      },
      quietIsEnough: false,
      ifUnreachable: "retry",
      unreadableNote: output.reason,
    });
  }

  return await settleClaim(company, row, args, {
    boardUrl: output.sourceUrl,
    identity: {
      canonicalName: output.canonicalName,
      shortDescription: output.shortDescription,
      longNotes: output.longNotes,
    },
    quietIsEnough: output.outcome === "no_openings",
    ifUnreachable: output.outcome === "found" ? "commit" : "retry",
    unreadableNote: FOUND_BUT_UNREADABLE,
  });
}

// Read the URL a claim is about, and turn what the read found into either the
// payload to commit or the end of the chain.
async function settleClaim(
  company: CompanyToEnrich,
  row: CompanyRow,
  args: EnrichOneArgs,
  claim: BoardClaim,
): Promise<Hunted> {
  const stop = (outcome: CompanyEnrichResult["outcome"]): Hunted => ({
    ok: false,
    result: { companyId: company.companyId, name: row.name, outcome },
  });
  const commitAt = (
    sourceUrl: string,
    learnedReader: LearnedReader | null,
  ): Hunted => ({
    ok: true,
    found: { ...claim.identity, sourceUrl },
    learnedReader,
  });

  if (claim.boardUrl) {
    const read = await readHuntedBoard({
      ...args,
      companyId: company.companyId,
      companyName: claim.identity.canonicalName,
      boardUrl: claim.boardUrl,
      quietIsEnough: claim.quietIsEnough,
    });
    if (read.kind === "reads") {
      return commitAt(read.sourceUrl, read.learnedReader);
    }
    if (read.kind === "unreachable") {
      return claim.ifUnreachable === "commit"
        ? commitAt(claim.boardUrl, null)
        : stop({
            kind: "hunter_failed",
            error: `their board couldn't be reached: ${read.error}`,
          });
    }
  }

  await markBlocked({
    companyId: company.companyId,
    userId: args.userId,
    blockReason: CompanyBlockReason.CANNOT_SCRAPE,
    blockNote: claim.unreadableNote,
  });
  return stop({ kind: "cannot_scrape", reason: claim.unreadableNote });
}
