// scrape_jobs_for_company tool — a thin wrapper over runScrapeJobsForCompany.
// Resolves the company slug, then delegates the whole scrape → triage → focus
// sequence to the procedure, which shares its scrape→persist core
// (scrapeJobsForCompany) with the walkthrough's on-entry board refresh. The
// procedure reports what happened; the wording of every agent-facing sentence,
// and which ToolErrorCode each rejected gate maps to, are this file's.
//
// handoff: true — this is Hank's EXPLICIT hand-off to the deterministic layer.
// Pulling new postings should feed them into scan + shortlist, and per the
// "nothing runs unless Hank hands off" invariant (AGENTS.md) that continuation
// must be a tool Hank knowingly calls, not a re-derivation that fires behind his
// back after a quiet turn. It queues the company walkthrough, which scans the
// new survivors (narrated); the procedure's own PRE_SCAN already triaged the
// delta, and Hank's pre-call narration already told the user what he's doing.

import { z } from "zod";

import { sayUiEvents } from "@/server/contracts";
import { resolveCompanyBySlug } from "@/server/entities/resolveBySlug";
import { toolError } from "@/server/platform/agent/toolError";
import type { ReconBoardResult } from "@/server/procedures/registry/reconBoard";
import {
  runScrapeJobsForCompany,
  type PreScanOutcome,
  type ScrapeOutcome,
} from "@/server/procedures/registry/scrapeJobsForCompany";

import { slugLookupError } from "../lib/slugLookupError";

import type { ToolDef, ToolResult } from "../lib/types";

const PARSER = z.object({
  company: z.string().min(1).describe("Company slug (e.g. 'stripe')."),
  context: z
    .string()
    .optional()
    .describe(
      "Optional one-sentence steering for the new postings' first-pass filter (e.g. 'user just said IC only this round').",
    ),
});

export const scrapeJobsForCompanyTool: ToolDef<z.infer<typeof PARSER>> = {
  name: "scrape_jobs_for_company",
  description:
    'Scrape a watchlist company\'s live job board and pick up anything new. Re-scrapes the careers page, diffs against the postings already on file, runs the cheap first-pass filter on the new ones, and — in a walkthrough — the survivors flow straight into the normal read-and-shortlist. Use this whenever the user wants a company\'s current roles or thinks something was missed: "any new postings?", "did you miss anything?", "look again", "check Stripe again". company_walkthrough re-checks the board on its own when it was last read more than a day ago (or never), so don\'t offer a separate re-check before walking a company — reach for this when the user wants a fresh look at a board read within the last day. Requires a careers URL already on file (set one with update_company; for a brand-new company use create_companies). It can\'t surface roles that aren\'t actually posted — if the board genuinely has few, that\'s the real count, not a failure. Takes ~5-30s.',

  handoff: true,
  affectsViewedState: true,
  parser: PARSER,
  async handle(input, ctx): Promise<ToolResult> {
    const r = await resolveCompanyBySlug(ctx.userId, input.company);
    if (!r.ok) return slugLookupError(r);
    const name = r.value.name;
    const result = await runScrapeJobsForCompany({
      ...ctx,
      companyId: r.value.id,
      extraContext: input.context,
    });

    if (!result.ok) {
      switch (result.kind) {
        case "not_on_watchlist":
          return toolError(
            "ENTITY_NOT_FOUND",
            `company ${name} is not on the watchlist — add it via create_companies first.`,
            "scrape_jobs_for_company:not_found:watchlist_entry",
          );
        case "company_closed":
          return toolError(
            "GATE_BLOCKED",
            `company ${name} is CLOSED (${result.closeReason ?? "no reason"}). Revive it via company_walkthrough first if you want to scrape its board.`,
            "scrape_jobs_for_company:gate:company_closed",
          );
        case "no_source_url":
          return toolError(
            "GATE_BLOCKED",
            `company ${name} has no careers URL on file. Use update_company to supply one before scraping its board.`,
            "scrape_jobs_for_company:gate:no_source_url",
          );
        case "failed":
          return toolError(
            "DISPATCH_ERROR",
            `scrape_jobs_for_company failed: ${result.error}`,
            "scrape_jobs_for_company:exception",
          );
      }
    }

    await sayUiEvents(ctx.say, result.events);
    // The company walkthrough scans and shortlists the new survivors.
    ctx.queue({ kind: "company_walkthrough", companyId: r.value.id });
    return { content: describeOutcome(name, result.outcome) };
  },
};

// A scrape that failed or found nothing is a normal outcome, not a tool error —
// Hank relays it and the company keeps the roles already on file.
function describeOutcome(name: string, outcome: ScrapeOutcome): string {
  switch (outcome.kind) {
    case "scrape_failed":
      if (outcome.failureKind === "transient") {
        return `scrape of ${name}: their board couldn't be reached just now (${outcome.error}). That is a rate limit or a passing outage, not a problem with the board — nothing changed, and trying again in a few minutes is the fix. Do NOT set the company aside over this.`;
      }
      return `scrape of ${name} failed: ${outcome.error}. Company unchanged — it keeps the roles already on file.${describeRecon(name, outcome.recon)}`;
    case "no_delta":
      return `scrape ${name}: no new postings since last scrape (board had ${outcome.totalJobs} job${outcome.totalJobs === 1 ? "" : "s"}${describeTruncation(outcome.truncatedAt)}). Status unchanged (${outcome.priorStatus}).${describeMissing(outcome.missingNotDelisted)}`;
    case "scraped":
      return [
        `scrape ${name}: ${outcome.newJobInteractions} new posting${outcome.newJobInteractions === 1 ? "" : "s"} (total ${outcome.totalJobs} on board${describeTruncation(outcome.truncatedAt)})`,
        ...(outcome.delistedJobs > 0
          ? [
              `${outcome.delistedJobs} posting${outcome.delistedJobs === 1 ? "" : "s"} came down off the board and ${outcome.delistedJobs === 1 ? "was" : "were"} marked no-longer-listed`,
            ]
          : []),
        ...(outcome.missingNotDelisted > 0
          ? [describeMissing(outcome.missingNotDelisted).trim()]
          : []),
        describePreScan(outcome.preScan),
        `lastScrapedJobsAt=${outcome.scrapeStartedAt.toISOString()}`,
      ].join("\n");
  }
}

// This company's board isn't one of the standard job boards, so it's read
// directly from their site — which is reliable enough to ADD roles but not to
// declare one gone for good. Hank has to be able to say so, and to offer the
// user the call, or a shrinking board silently looks like a static one.
function describeMissing(missingNotDelisted: number): string {
  if (missingNotDelisted <= 0) return "";
  return ` NOTE: ${missingNotDelisted} role${missingNotDelisted === 1 ? "" : "s"} we hold open ${missingNotDelisted === 1 ? "was" : "were"} not in this read. Their site isn't a standard job board, so nothing is marked no-longer-listed automatically here — mention it and offer to close them if the user says they're gone.`;
}

// Recon ran because the board was unreadable. Its verdict is what Hank tells
// the user, in his own words — never the mechanism.
function describeRecon(
  name: string,
  recon: ReconBoardResult | undefined,
): string {
  if (!recon) return "";
  switch (recon.kind) {
    case "learned":
      return ` Worked out how to read ${name}'s site (${recon.jobCount} postings), but the follow-up read didn't land — try again shortly.`;
    case "needs_browser":
      return ` Their openings only appear once the page fully loads in a browser, which isn't something this can do. If the user pastes a specific role's link, that role can still be worked.`;
    case "needs_auth":
      return ` Their board is behind a login or a bot check, so it can't be read at all.`;
    case "exhausted":
      return ` Tried every way of reading their site and none worked: ${recon.note}`;
    case "skipped":
      return "";
  }
}

// A capped board is a partial view, and saying "42 roles" about it is wrong.
// Also worth Hank knowing that nothing gets marked no-longer-listed on such a
// pass, so "their board shrank" is not a conclusion available to him here.
function describeTruncation(truncatedAt: number | undefined): string {
  if (truncatedAt == null) return "";
  return ` — PARTIAL: this is the first ${truncatedAt} of a larger board, so it is not the full list, and nothing was marked no-longer-listed this pass`;
}

function describePreScan(preScan: PreScanOutcome): string {
  switch (preScan.kind) {
    case "failed":
      return `PRE_SCAN pt1 failed: ${preScan.error}`;
    case "cold_start":
      return `PRE_SCAN pt1: cold-start bail (no thesis yet)`;
    case "ran":
      return `PRE_SCAN pt1: ${preScan.skippedJobs} skipped across ${preScan.buckets} bucket${preScan.buckets === 1 ? "" : "s"}; survivors=${preScan.survivingJobs}; company → ${preScan.survivingJobs > 0 ? "READY" : "CAUGHT_UP"}`;
  }
}
