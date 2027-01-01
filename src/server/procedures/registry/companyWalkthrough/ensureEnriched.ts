// Step 0a of the company walkthrough: make sure we know WHO this company is before doing
// anything with their board.
//
// The chain itself is shared (procedures/registry/enrichCompanies) and is a
// cheap Postgres round-trip once a company's flags are stamped, so this runs on
// every entry. What's local is the consequence: mid-walkthrough there is no
// picker to render, so an ambiguous name gets set aside with a note rather than
// handed back as candidates — the one outcome the chain deliberately leaves to
// its caller.

import { statusEvent } from "@/server/contracts";
import type { StepArgs } from "@/server/contracts";
import { prisma } from "@/server/db/prisma";
import { blockCompany } from "@/server/entities/companies/setCompanyAside";
import { CompanyBlockReason } from "@/server/generated/prisma/client";
import { runEnrichCompanies } from "@/server/procedures/registry/enrichCompanies";
import { urlHost } from "@/shared/utils/url";

import { narrateCompanyBlock } from "./narration";
import { sayStateChange } from "./sayStateChange";

type EnsureEnrichedResult =
  | { wrapped: true; endedCompanyId?: string }
  // `companyId` can DIFFER from the one passed in: if the hunted board URL
  // already belonged to another Company row, the two were merged into that
  // row. The arm must carry on with this id.
  | { wrapped: false; companyId: string };

export async function ensureEnriched(
  input: StepArgs & { companyId: string },
): Promise<EnsureEnrichedResult> {
  const { companyId, ...args } = input;
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: { name: true, slug: true, basicInfoHuntedAt: true },
  });
  if (!company) {
    // Shouldn't happen — the picker only surfaces companies that exist.
    await args.say(
      statusEvent("Couldn't find that company on the watchlist — moving on."),
    );
    return { wrapped: true };
  }
  const displayName = company.name;

  // Only the hunt is slow enough to narrate; a logo-only backfill is silent.
  if (!company.basicInfoHuntedAt) {
    await args.say(statusEvent(`Looking for ${displayName}'s careers page…`));
  }

  const { results } = await runEnrichCompanies({
    ...args,
    companies: [{ companyId, slug: company.slug, name: displayName }],
  });
  const result = results[0];

  // A lookup that didn't finish says nothing about the company, so its status
  // isn't touched: it stays where it was and the next walk is a clean retry.
  const lookupFailed = async (error: string): Promise<EnsureEnrichedResult> => {
    await args.say(
      statusEvent(
        `I hit a snag looking up ${displayName}'s job page just now — nothing's changed on your list, so give it another go in a bit.`,
      ),
    );
    // The raw error (ATS slugs, 429s) is developer-speak and goes to the log.
    console.warn(`[ensureEnriched] ${displayName} lookup failed: ${error}`);
    return { wrapped: true };
  };
  if (!result) return await lookupFailed("out of time");

  const setAside = async (
    reason: CompanyBlockReason,
    note: string,
  ): Promise<EnsureEnrichedResult> => {
    await blockCompany({ userId: args.userId, companyId, reason, note });
    await sayStateChange(
      args.say,
      narrateCompanyBlock({
        companyId,
        companyName: displayName,
        reason,
        note,
      }),
    );
    return { wrapped: true, endedCompanyId: companyId };
  };

  switch (result.outcome.kind) {
    case "not_found":
      await args.say(
        statusEvent("Couldn't find that company on the watchlist — moving on."),
      );
      return { wrapped: true };

    case "hunter_failed":
      return await lookupFailed(result.outcome.error);

    case "no_board": {
      // The chain already wrote BLOCKED with the reason — narrate and wrap. The
      // note is the hunter's own sentence, written for the user.
      const reason = result.outcome.parentCompany
        ? CompanyBlockReason.NO_OWN_BOARD
        : CompanyBlockReason.NO_PUBLIC_BOARD;
      await sayStateChange(
        args.say,
        narrateCompanyBlock({
          companyId,
          companyName: displayName,
          reason,
          note: result.outcome.reason,
        }),
      );
      return { wrapped: true, endedCompanyId: companyId };
    }

    case "cannot_scrape":
      // The chain already wrote BLOCKED/CANNOT_SCRAPE — narrate and wrap.
      // Truthful + friendly; never surface the raw reason.
      await args.say(
        statusEvent(
          `Looks like I can't quite read ${displayName}'s job page — I'll set it aside for now.`,
        ),
      );
      await sayStateChange(
        args.say,
        narrateCompanyBlock({
          companyId,
          companyName: displayName,
          reason: CompanyBlockReason.CANNOT_SCRAPE,
          note: "I couldn't find a job board for them that I can read.",
        }),
      );
      return { wrapped: true, endedCompanyId: companyId };

    case "ambiguous": {
      // The name collides with ≥2 real companies. Guessing one is exactly the
      // bug this outcome prevents, and there's no picker mid-walkthrough — so
      // set it aside with a note naming the candidates. The user can re-add it
      // with a hint (or supply a URL) later.
      const candidates = result.outcome.candidates;
      const names = candidates.map((c) => c.canonicalName).join(" / ");
      await args.say(
        statusEvent(
          `"${displayName}" matches more than one company (${names}) — I'll set it aside so you can tell me which one you meant.`,
        ),
      );
      return await setAside(
        CompanyBlockReason.AMBIGUOUS_NAME,
        `Ambiguous name — candidates: ${candidates
          .map((c) => `${c.canonicalName} (${c.sourceUrl})`)
          .join("; ")}`,
      );
    }

    case "enriched":
      if (result.outcome.hunted && result.outcome.sourceUrl) {
        await args.say(
          statusEvent(
            `Found ${result.name}'s careers page at ${urlHost(result.outcome.sourceUrl) ?? result.outcome.sourceUrl}.`,
          ),
        );
      }
      return { wrapped: false, companyId: result.companyId };

    case "already_enriched":
      return { wrapped: false, companyId: result.companyId };
  }
}
