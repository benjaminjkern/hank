// The discovery commit's add: create stubs for the kept names (openAddBatch),
// then enrich them (runChecklistAdd), over as many runs as the batch needs.
//
// "Enrich" here is identity only — careers URL, canonical name, description,
// logo. Roles are NOT pulled in: that happens the first time the user walks the
// company (or on an explicit scrape_jobs_for_company). So the ✓ lines carry no
// role count, and every company lands at NEW, which is where whats_next's
// backlog picks them up.
//
// The ✓ lines are the narration; the caller then offers what landed to start
// on. A disambiguation picker is the one exception: it's a genuine wait-for-user
// question, so it's reported back and the caller stops rather than stacking
// another widget under an unanswered one.

import { statusEvent, widgetEvent } from "@/server/contracts";
import type {
  DiscoveryCommitUnderWay,
  NamedCompany,
  Say,
} from "@/server/contracts";
import { prisma } from "@/server/db/prisma";
import { createCompanyStubs } from "@/server/entities/companies/createCompanyStubs";
import { procedure } from "@/server/procedures/lib/procedure";
import type {
  PickedCompany,
  DisambiguationResolution,
} from "@/server/widgets/parse";
import { joinList } from "@/shared/utils/text";

import { runEnrichCompanies } from "./enrichCompanies";

import type { CompanyEnrichResult, WatchlistAddArgs } from "./types";

// One commit's companies, as far as they've got: still to look up, landed on the
// watchlist, and matching more than one company.
type AddBatch = Omit<DiscoveryCommitUnderWay, "passed">;

// One user-facing line per finished company. Terminal outcomes stay plain — the
// raw hunter reason (ATS slugs, 404s, fetch_url) is developer-speak.
function lineFor(result: CompanyEnrichResult): string | null {
  switch (result.outcome.kind) {
    case "enriched":
    case "already_enriched":
      return alreadyOnWatchlist(result)
        ? `${result.name} is already on your list.`
        : `✓ Added ${result.name}.`;
    case "cannot_scrape":
      return `I couldn't find a readable job board for ${result.name} — they're on your list, set aside for now, and I can try again anytime.`;
    case "no_board":
      return result.outcome.parentCompany
        ? `${result.name} hires through ${result.outcome.parentCompany} rather than a board of their own — they're on your list, set aside. Want me to add ${result.outcome.parentCompany} instead?`
        : `${result.name} doesn't post their openings anywhere I can read — they're on your list, set aside.`;
    case "hunter_failed":
      return `I couldn't look up ${result.name} just now — they're on your list and we can try again.`;
    case "not_found":
      return null;
    case "ambiguous":
      // Deferred to the picker — don't claim it was added.
      return null;
  }
}

// `awaitingDisambiguation` = a picker is on screen and owes an answer, so the
// caller must not follow it with anything. `batch.added` is the companies that
// actually landed, each the row its lookup ended on (which differs from the stub
// when the stub was merged into an existing company) — what the caller reports
// back to the user, so a name that failed its lookup or was already on the list
// isn't in it. `batch.toLookUp` is what the run had no time for, and the picker
// waits until it's empty.
export type ChecklistAddResult = {
  awaitingDisambiguation: boolean;
  batch: AddBatch;
};

// The lookups finish in whatever order the pool gets to them; put the landed
// ones back in the order they were asked for. One that was merged into an
// existing company has an id the request never named, so it goes last.
function inAskedOrder(
  added: NamedCompany[],
  asked: Array<{ companyId: string }>,
): NamedCompany[] {
  const rank = new Map(asked.map((a, i) => [a.companyId, i]));
  const at = (c: NamedCompany) => rank.get(c.companyId) ?? asked.length;
  return [...added].sort((a, b) => at(a) - at(b));
}

// Did this add put a company on the watchlist? "already_enriched" counts: the
// company is there and ready, which is what the user asked for. A name that
// turned out to be a company they were already watching does not.
function landed(result: CompanyEnrichResult): boolean {
  return (
    (result.outcome.kind === "enriched" ||
      result.outcome.kind === "already_enriched") &&
    !alreadyOnWatchlist(result)
  );
}

function alreadyOnWatchlist(result: CompanyEnrichResult): boolean {
  return (
    result.outcome.kind === "enriched" &&
    result.outcome.mergedIntoExisting?.alreadyOnWatchlist === true
  );
}

// Put the kept names on the watchlist (dedupe-aware) and say which of them there
// is anything to look up for. Each pick's disambiguation context (suggestion
// reasoning) and captured board URL ride along for the URL hunter. Names already
// on the list come back `existed` and are left out.
export async function openAddBatch(
  args: WatchlistAddArgs & { say: Say },
  picks: PickedCompany[],
): Promise<AddBatch> {
  const stubs = await createCompanyStubs(
    args.userId,
    picks.map((p) => ({
      name: p.name,
      context: p.context,
      candidateUrl: p.url,
    })),
  );
  const toLookUp = stubs
    .filter((s) => s.kind !== "existed")
    .map((s) => ({
      companyId: s.companyId,
      slug: s.slug,
      name: s.name,
      context: s.context,
      candidateUrl: s.candidateUrl,
    }));
  if (picks.length > 0 && toLookUp.length === 0) {
    await args.say({
      type: "text",
      text:
        picks.length === 1
          ? `That one's already on your list.`
          : `Those are already on your list.`,
    });
  }
  return { toLookUp, added: [], ambiguous: [] };
}

export const runChecklistAdd = procedure(
  "checklist_add",
  async (
    input: WatchlistAddArgs & {
      say: Say;
      batch: AddBatch;
      // The last run looked up part of this batch.
      resuming: boolean;
    },
  ): Promise<ChecklistAddResult> => {
    const { batch, resuming, ...args } = input;
    if (batch.toLookUp.length === 0) {
      return { awaitingDisambiguation: false, batch };
    }

    const willRun = batch.toLookUp.length;
    await args.say(
      statusEvent(
        resuming
          ? `Looking up the other ${willRun === 1 ? "one" : willRun}…`
          : `Looking up ${willRun} ${willRun === 1 ? "company" : "companies"} — I check each careers page, so give me a moment…`,
      ),
    );

    // Companies the hunter couldn't disambiguate — collected here and surfaced as
    // ONE picker at the end of the batch rather than pausing mid-loop (the pool
    // can't put up a widget and wait per company).
    const ambiguous = [...batch.ambiguous];
    const landedCompanies: NamedCompany[] = [];
    const { notReached } = await runEnrichCompanies({
      ...args,
      companies: batch.toLookUp,
      onProgress: async (ev) => {
        if (ev.type === "company_started") {
          await args.say(statusEvent(`Looking up ${ev.name}…`));
          return;
        }
        const { result } = ev;
        if (landed(result)) {
          landedCompanies.push({
            companyId: result.companyId,
            name: result.name,
          });
        }
        if (result.outcome.kind === "ambiguous") {
          ambiguous.push({
            companyId: result.companyId,
            name: result.name,
            candidates: result.outcome.candidates.map((c) => ({
              chosenUrl: c.sourceUrl,
              canonicalName: c.canonicalName,
              shortDescription: c.shortDescription,
            })),
          });
          return;
        }
        const line = lineFor(result);
        if (line) await args.say({ type: "text", text: line });
        // This company is now persisted — show it on the dashboard immediately
        // rather than waiting for the whole batch to finish.
        await args.say({ type: "refresh_viewed_state" });
      },
    });

    const after: AddBatch = {
      toLookUp: notReached,
      added: [...batch.added, ...inAskedOrder(landedCompanies, batch.toLookUp)],
      ambiguous,
    };
    if (notReached.length > 0) {
      await args.say(
        statusEvent(
          `${willRun - notReached.length} of those done, ${notReached.length} to go.`,
        ),
      );
      return { awaitingDisambiguation: false, batch: after };
    }

    // Name collisions: surface the disambiguation picker (a genuine wait-for-user
    // question). Resolving it chains into runDisambiguationResolution.
    if (ambiguous.length > 0) {
      await args.say({
        type: "text",
        text:
          ambiguous.length === 1
            ? `One name matched more than one company — which did you mean?`
            : `A few names matched more than one company — pick which you meant.`,
      });
      await args.say(
        widgetEvent("company_disambiguation", {
          companies: ambiguous,
        }),
      );
      return { awaitingDisambiguation: true, batch: after };
    }
    return { awaitingDisambiguation: false, batch: after };
  },
);

// Resolve the user's disambiguation picks: commit the chosen board URL through
// the same chain (which skips the hunt because the URL is already decided) and
// narrate one line each.
export const runDisambiguationResolution = procedure(
  "disambiguation_resolution",
  async (
    input: WatchlistAddArgs & {
      say: Say;
      resolved: DisambiguationResolution[];
    },
  ): Promise<NamedCompany[]> => {
    const { resolved, ...args } = input;
    const companies = await prisma.company.findMany({
      where: { id: { in: resolved.map((r) => r.companyId) } },
      select: { id: true, slug: true },
    });
    const slugById = new Map(companies.map((c) => [c.id, c.slug]));

    const toEnrich = resolved
      // A stub removed between render and submit just drops out.
      .filter((r) => slugById.has(r.companyId))
      .map((r) => ({
        companyId: r.companyId,
        slug: slugById.get(r.companyId)!,
        name: r.canonicalName,
        resolved: {
          canonicalName: r.canonicalName,
          sourceUrl: r.chosenUrl,
          shortDescription: r.shortDescription,
        },
      }));
    if (toEnrich.length === 0) return [];

    const added: NamedCompany[] = [];
    const { notReached } = await runEnrichCompanies({
      ...args,
      companies: toEnrich,
      onProgress: async (ev) => {
        if (ev.type === "company_started") {
          await args.say(statusEvent(`Setting up ${ev.name}…`));
          return;
        }
        if (landed(ev.result)) {
          added.push({ companyId: ev.result.companyId, name: ev.result.name });
        }
        const line = lineFor(ev.result);
        if (line) await args.say({ type: "text", text: line });
        await args.say({ type: "refresh_viewed_state" });
      },
    });
    if (notReached.length > 0) {
      await args.say({
        type: "text",
        text: `I ran out of time before setting up ${joinList(notReached.map((c) => c.name))} — ${notReached.length === 1 ? "it's" : "they're"} on your list, and I'll look ${notReached.length === 1 ? "it" : "them"} up when we get there.`,
      });
    }
    return inAskedOrder(added, toEnrich);
  },
);
