// Make the discovery list real: add every company still checked, record the
// unchecked ones so the search stops proposing them. Entered by `commit_discovery`
// — Hank's tool, or the panel's "Looks good" when nothing is left to discuss.
//
// The board's analogue, down to the shape — the user negotiates on a panel, and
// ONE agent call settles the whole surface. It settles the BATCH, not "the
// marked rows": every candidate arrives checked, so there is no third state to
// leave behind and nothing on screen survives the commit.
//
// A long list takes more than one run to look up. The list is settled before the
// first lookup, so `underWay` is what a later run picks up from.
//
// It reads the same view the panel drew, which is what guarantees the commit
// acts on exactly what the user was looking at rather than on a pool query that
// could have drifted.
//
// A pass is a BIT: this name, wrong. The reason lives in the conversation around
// it, where one sentence covers the batch, so the relay below puts the passes in
// the transcript and lets the ordinary consolidation pass read them together
// with whatever the user actually said. What lands in memory is the PATTERN, not
// the roster.

import { appendPipelineActivity } from "@/server/agent/session/appendMessages";
import { sayUiEvents, widgetEvent } from "@/server/contracts";
import type {
  DiscoveryCommitUnderWay,
  StepArgs,
  StepOutcome,
} from "@/server/contracts";
import { settleSuggestionBatch } from "@/server/entities/companies/suggestionMark";
import { CompanySuggestionVerdict } from "@/server/generated/prisma/client";
import { buildShowEvents } from "@/server/panels/showEvents";
import { procedure } from "@/server/procedures/lib/procedure";
import { hasTimeToFile } from "@/server/procedures/lib/stepBudget";
import { runConsolidateSessionMemory } from "@/server/procedures/registry/consolidateSessionMemory";
import {
  openAddBatch,
  runChecklistAdd,
} from "@/server/procedures/registry/enrichCompanies";
import { loadDiscoveryList } from "@/server/views/discoveryList";
import { loadJustAddedCompanies } from "@/server/views/justAddedPicker";

function renderPassRelay(passed: string[], added: string[]): string {
  const kept = added.length
    ? `added ${added.length} (${added.join(", ")})`
    : "added none of them";
  return [
    `The user went through the companies you found and unchecked ${passed.length} of them — ${kept}:`,
    ...passed.map((name) => `- ${name}`),
    "",
    "They unchecked these without being asked why, so whatever reason exists is in what they've SAID, not here. If they told you what was off about the batch, that's the signal — one stated preference generalizes further than the list of names does. If they said nothing, treat it as mild negative signal on the shape of these companies and don't decide a motive for them.",
  ].join("\n");
}

// Settle the list on screen and put the kept names on the watchlist. Null when
// there's no list to settle.
async function settleList(
  args: StepArgs,
): Promise<DiscoveryCommitUnderWay | null> {
  const { rows } = await loadDiscoveryList(args.userId);
  if (rows.length === 0) return null;

  const toAdd = rows.filter((r) => r.checked);
  const toPass = rows.filter((r) => !r.checked);

  // Verdicts first, so they're on file even if the enrich below fails or the
  // user hits Stop partway through it.
  await settleSuggestionBatch({
    userId: args.userId,
    decided: [
      ...toAdd.map((r) => ({
        id: r.id,
        verdict: CompanySuggestionVerdict.ADDED,
      })),
      ...toPass.map((r) => ({
        id: r.id,
        verdict: CompanySuggestionVerdict.DECLINED,
      })),
    ],
  });

  // The list stopped existing on the line above — every row now has a verdict,
  // so the panel is drawing a negotiation that's over. Move it off HERE rather
  // than after the work below: the enrichment is a couple of minutes of live
  // careers-page reads and the consolidation is two LLM calls, and until this
  // ran at the end of all that, the user watched a settled list the whole time
  // and kept it forever if anything cut the run short. Same move, same reason,
  // as the "Looks good to me" path (panels/commitNegotiation.ts).
  await sayUiEvents(args.say, (await buildShowEvents(args.userId)).events);

  // Each pick carries the search's own case for it (→ hunter extraContext) and
  // any captured board URL (→ hunter candidateUrl), not just the bare name —
  // that's what stops a name collision resolving to the wrong company.
  const batch = await openAddBatch(
    args,
    toAdd.map((r) => ({
      name: r.name,
      context: r.reason,
      ...(r.url ? { url: r.url } : {}),
    })),
  );
  return { ...batch, passed: toPass.map((r) => r.name) };
}

export const runCommitDiscovery = procedure(
  "commit_discovery",
  async (
    input: StepArgs & { underWay?: DiscoveryCommitUnderWay },
  ): Promise<StepOutcome> => {
    const { underWay, ...args } = input;
    const commit = underWay ?? (await settleList(args));
    if (!commit) {
      await args.say({
        type: "text",
        text: "There's no company list on screen right now — say the word and I'll go find some.",
      });
      return {};
    }

    const { passed } = commit;
    const { batch, awaitingDisambiguation } = await runChecklistAdd({
      ...args,
      batch: commit,
      resuming: underWay !== undefined,
    });
    // A disambiguation picker is a genuine wait-for-user question — stop rather
    // than stacking the just-added card under an unanswered one. Answering it
    // brings that card up.
    if (awaitingDisambiguation) return {};
    if (
      batch.toLookUp.length > 0 ||
      (passed.length > 0 && !hasTimeToFile(args))
    ) {
      return {
        next: { kind: "commit_discovery", underWay: { ...batch, passed } },
      };
    }

    // Only a pass is worth a consolidation pass. Keeping what the search proposed
    // says nothing new — the added companies are on the watchlist, which the next
    // search already reads.
    if (passed.length > 0) {
      // Hank-only channel: the user knows what they unchecked, and this is here so
      // the consolidation pass below has the passes stated plainly.
      await appendPipelineActivity(
        args.sessionId,
        renderPassRelay(
          passed,
          batch.added.map((c) => c.name),
        ),
        { runId: args.runId },
      );
      await runConsolidateSessionMemory(args);
    }

    // What landed, to start on — the next step after an add, rather than the
    // general what's-next picker, which answers a question they didn't ask.
    await args.say(
      widgetEvent(
        "just_added_picker",
        await loadJustAddedCompanies(
          batch.added.map((c) => c.companyId),
          passed.length,
        ),
      ),
    );
    return {};
  },
);
