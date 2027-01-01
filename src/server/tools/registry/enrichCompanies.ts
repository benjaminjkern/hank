// enrich_companies — work out who a company is: careers/ATS URL, canonical
// name, description, verified logo. Two shapes, one chain:
//   - no `companies` → every NEW stub the user just added, gaps only. Ends by
//     showing the what's-next picker, because "I'm done adding" is the only
//     reason to call it this way.
//   - `companies: [...]` → just those, and `force` re-runs the lookup from
//     scratch when the details on file look wrong. No picker: the user asked to
//     fix a company, not to be asked what's next.
//
// It does NOT pull in roles — that's scrape_jobs_for_company, or the walkthrough
// on entry.

import { z } from "zod";

import { prisma } from "@/server/db/prisma";
import { resolveCompaniesBySlug } from "@/server/entities/resolveBySlug";
import { CompanyStatus } from "@/server/generated/prisma/client";
import {
  runEnrichCompanies,
  type CompanyEnrichResult,
  type CompanyToEnrich,
} from "@/server/procedures/registry/enrichCompanies";

import { slugLookupError } from "../lib/slugLookupError";

import type { ToolDef } from "../lib/types";

const PARSER = z.object({
  companies: z
    .array(z.string().min(1))
    .optional()
    .describe(
      "Company slugs (e.g. ['stripe']). Omit to look up every newly-added company.",
    ),
  force: z
    .boolean()
    .optional()
    .describe(
      "Redo the lookup even if it's already been done. Use when the details on file look wrong.",
    ),
});

// Agent-facing, so it names what happened rather than how it read.
function lineFor(result: CompanyEnrichResult): string {
  switch (result.outcome.kind) {
    case "enriched": {
      const did = [
        result.outcome.hunted ? "looked up its careers page" : null,
        result.outcome.logoVerified ? "checked its logo" : null,
      ].filter(Boolean);
      const merge = result.outcome.mergedIntoExisting;
      const merged = !merge
        ? ""
        : merge.alreadyOnWatchlist
          ? " (the same company as one already on the user's watchlist — the two are merged, and that entry is as they left it)"
          : " (merged into the company already on file with that board)";
      return `- ${result.name}: ${did.join(" and ")}${merged}`;
    }
    case "already_enriched":
      return `- ${result.name}: already up to date`;
    case "cannot_scrape":
      return `- ${result.name}: no readable job board found — set aside as blocked, revivable if the user supplies a URL`;
    case "no_board":
      return result.outcome.parentCompany
        ? `- ${result.name}: has no board of its own — its roles are posted by ${result.outcome.parentCompany}. Set aside as blocked; offer to track ${result.outcome.parentCompany} instead`
        : `- ${result.name}: posts its openings nowhere public (${result.outcome.reason}) — set aside as blocked; re-checking won't change that unless the user has a link`;
    case "ambiguous":
      return `- ${result.name}: the name matches more than one real company (${result.outcome.candidates.map((c) => c.canonicalName).join(" / ")}) — left as-is; ask the user which they meant`;
    case "hunter_failed":
      return `- ${result.name}: lookup didn't finish this time (${result.outcome.error}) — nothing changed, still on the list, safe to retry`;
    case "not_found":
      return `- ${result.name}: no longer on the watchlist`;
  }
}

export const enrichCompaniesTool: ToolDef<z.infer<typeof PARSER>> = {
  name: "enrich_companies",
  affectsViewedState: true,
  description:
    "Look up who a company is: its careers/ATS page, canonical name, one-line description, and logo. Call with NO arguments when the user is done adding companies (they said they're finished) — it looks up every newly-added company; then call show_whats_next to put their options up. Call with `companies` (slugs) to look up specific ones, plus `force: true` to redo it from scratch when a company's details look wrong (wrong careers page, garbled name, wrong logo). Safe to call when there's nothing to look up. This reads live careers pages a few at a time (~5-30s each), so BEFORE calling, narrate what's happening in plain English so the wait makes sense. NOTE: this does not pull in open roles — roles come in when the user walks the company, or via scrape_jobs_for_company.",
  parser: PARSER,
  async handle(input, ctx) {
    const targeted = input.companies && input.companies.length > 0;

    let companies: CompanyToEnrich[];
    if (targeted) {
      const resolved: CompanyToEnrich[] = [];
      // One query for the whole list, not one per company.
      const lookups = await resolveCompaniesBySlug(
        ctx.userId,
        input.companies!,
      );
      for (const r of lookups.values()) {
        if (!r.ok) return slugLookupError(r);
        resolved.push({
          companyId: r.value.id,
          slug: r.value.slug,
          name: r.value.name,
        });
      }
      companies = resolved;
    } else {
      // Every NEW company — including ones that already have a sourceUrl
      // globally (a popular company another user mapped). The chain no-ops on
      // those, which is the point of the flags.
      const news = await prisma.companyInteraction.findMany({
        where: { userId: ctx.userId, status: CompanyStatus.NEW },
        select: { company: { select: { id: true, name: true, slug: true } } },
      });
      companies = news.map((n) => ({
        companyId: n.company.id,
        slug: n.company.slug,
        name: n.company.name,
      }));
    }

    const { results, notReached } = await runEnrichCompanies({
      ...ctx,
      companies,
      force: input.force,
    });

    // Before the rest of the result, so he finishes the job before moving on.
    const unfinished =
      notReached.length > 0
        ? `\n\nNot looked up yet: ${notReached.map((c) => c.slug).join(", ")}. This call ran out of time before reaching ${notReached.length === 1 ? "it" : "them"}, and nothing about ${notReached.length === 1 ? "it" : "them"} changed. Call enrich_companies again with ${notReached.length === 1 ? "it" : "these"}${input.force ? " and force: true" : ""} to finish.`
        : "";
    const head = companies.length
      ? `looked up ${results.length} compan${results.length === 1 ? "y" : "ies"}:\n${results.map(lineFor).join("\n")}`
      : `nothing new to look up — every company on the watchlist already has its details.`;

    if (targeted || unfinished) return { content: `${head}${unfinished}` };
    return {
      content: `${head}\n\nNothing moves on its own after this: if the user said what to look at next, hand off to it; otherwise call show_whats_next to put their options up. Roles get pulled in when a company is walked.`,
    };
  },
};
