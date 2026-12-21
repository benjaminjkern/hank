// Enrich ONE company — the unit the batch fans out over.
//
// "Enriched" is an IDENTITY fact and nothing more: who this company is
// (canonical name + description), where their board lives (sourceUrl), and
// whether the logo we'd render is really theirs. Both flags are global,
// user-independent Company columns, so a second user adding the same company
// reuses the work.
//
// This chain does NOT scrape, upsert jobs, prescan, or land a company status —
// pulling roles in is a separate step that runs AFTER a company is enriched
// (`scrape_jobs_for_company`, or the walkthrough on entry). Folding them
// together is what made five near-identical enrich paths drift apart.

import { prisma } from "@/server/db/prisma";
import { CompanyBlockReason } from "@/server/generated/prisma/client";
import type { RunContext } from "@/server/platform/runContext";
import { testScrape } from "@/server/platform/scrape";
import { detectAts } from "@/server/platform/scrape/ats";
import { MIN_REAL_JOBS } from "@/server/platform/scrape/ats/shared";
import { withScrapeSignal } from "@/server/platform/scrape/scrapeSignal";
import { runReconBoard } from "@/server/procedures/registry/reconBoard";
import { runVerifyCompanyLogo } from "@/server/procedures/registry/verifyCompanyLogo";
import { runSubAgent } from "@/server/subagents/lib/runSubAgent";
import { companyBasicInfoSubAgent } from "@/server/subagents/registry/companyBasicInfo";
import type { LogoVerifierResult } from "@/server/subagents/registry/logoVerifier";
import { companyLogoUrl } from "@/shared/companyLogo";

import { applyLogoVerdict } from "./applyLogoVerdict";
import { commitHuntedUrl, type CommittedCompany } from "./commitHuntedUrl";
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
  const picked = company.resolved ?? null;
  if (picked || args.force || !row.basicInfoHuntedAt) {
    const huntResult = picked
      ? ({ ok: true, found: picked } as const)
      : await hunt(company, row, args);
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
  }

  // ── Logo: is the mark we'd render actually theirs? ──
  // Errors are swallowed and the verdict is stamped either way: "verified" means
  // the check RAN, so a company with no derivable logo doesn't re-check forever.
  let logoVerified = false;
  if (args.force || !logoVerifiedAt) {
    const candidate = companyLogoUrl(sourceUrl, logoUrl);
    let verdict: LogoVerifierResult | null = null;
    if (candidate.length > 0) {
      try {
        verdict = await runVerifyCompanyLogo({
          ...args,
          companyName: name,
          candidateLogoUrl: candidate,
          companyId,
        });
      } catch (err) {
        console.warn(`[enrichCompanies] logo verify failed for ${name}:`, err);
      }
    }
    await applyLogoVerdict({ companyId, verdict });
    logoVerified = true;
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

// Run the URL hunter. Either yields the payload to commit, or ends the chain —
// the outcomes with nothing to commit differ in who cleans up after them.
async function hunt(
  company: CompanyToEnrich,
  row: CompanyRow,
  args: EnrichOneArgs,
): Promise<
  { ok: true; found: HuntFound } | { ok: false; result: CompanyEnrichResult }
> {
  const stop = (outcome: CompanyEnrichResult["outcome"]) =>
    ({
      ok: false,
      result: { companyId: company.companyId, name: row.name, outcome },
    }) as const;

  const hunter = await runSubAgent(
    companyBasicInfoSubAgent,
    {
      companyName: row.name,
      extraContext: company.context,
      candidateUrl: company.candidateUrl,
    },
    args,
  );

  // Transient (API error / timeout / turn exhaustion) — leave the row alone so a
  // retry is a retry, not a revive.
  if (!hunter.ok) return stop({ kind: "hunter_failed", error: hunter.error });
  const output = hunter.output;

  if (output.outcome === "found") return { ok: true, found: output };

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

  // What's left is a claim about one URL — "this is their board and it's
  // quiet", or "this is the closest I got and it wouldn't read" — and either is
  // settled by reading that URL rather than by taking the hunter's word for it.
  const boardUrl =
    output.outcome === "no_openings"
      ? output.sourceUrl
      : output.bestCandidateUrl;
  const reason =
    output.outcome === "no_openings"
      ? "I found their careers page but couldn't read any openings off it."
      : output.reason;
  const foundAt = (sourceUrl: string): { ok: true; found: HuntFound } => ({
    ok: true,
    // The hunter's own identity findings ride along; a blank description is
    // honest when it never worked out who they are, and a later enrich fills it.
    found: {
      sourceUrl,
      canonicalName: output.canonicalName ?? row.name,
      shortDescription: output.shortDescription ?? "",
      longNotes: output.longNotes,
    },
  });

  if (boardUrl && detectAts(boardUrl)) {
    const read = await withScrapeSignal(args.signal, () =>
      testScrape(boardUrl),
    );
    args.signal?.throwIfAborted();
    // A quiet board is this company's on the hunter's say-so that their own
    // site led to it. One it gave up on has to carry real postings, the same
    // bar as a board it reported found.
    if (
      read.ok &&
      (output.outcome === "no_openings" || read.jobCount >= MIN_REAL_JOBS)
    ) {
      return foundAt(read.boardUrl);
    }
    // Rate limited, or down for a minute. That is about the minute, so the row
    // is left exactly as a failed lookup leaves it and the next try is clean.
    if (!read.ok && read.transient) {
      return stop({
        kind: "hunter_failed",
        error: `their board couldn't be reached: ${read.error}`,
      });
    }
    // A board we already have a reader for, and the reader came back empty:
    // there is no better read-plan to work out, so recon has nothing to add.
  } else if (boardUrl) {
    // Last chance before the company is set aside. This is the ONLY moment
    // recon can reach a company whose board nothing recognizes: giving up here
    // writes no sourceUrl, and every later escalation (the scrape paths, the
    // backfill script) is keyed on having one — so without this branch such a
    // company is BLOCKED permanently, unreachable by anything downstream.
    const recon = await runReconBoard({
      ...args,
      companyId: company.companyId,
      companyName: output.canonicalName ?? row.name,
      sourceUrl: boardUrl,
    });
    // Recon proved the board readable, so the page the hunter gave up on IS
    // this company's board — commit it exactly as a found one.
    if (recon.kind === "learned") return foundAt(boardUrl);
  }

  await markBlocked({
    companyId: company.companyId,
    userId: args.userId,
    blockReason: CompanyBlockReason.CANNOT_SCRAPE,
    blockNote: reason,
  });
  return stop({ kind: "cannot_scrape", reason });
}
