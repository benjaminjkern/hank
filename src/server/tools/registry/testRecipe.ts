// Run a candidate BoardRecipe against the live board and report what came back.
//
// SUB-AGENT ONLY — deliberately absent from `hankTools` (agent/hank/toolset.ts); Hank never sees it. This is what makes recon safe, the
// same way `test_scrape` makes the URL hunter safe: the model doesn't get to
// ASSERT that a plan works, it has to watch the runner execute it and read the
// postings that came out. A recipe that survives this has been checked by
// validate.ts, not by the model's confidence.
//
// Nothing here writes. The recipe is persisted by the procedure that ran the
// sub-agent, after it returns.

import { z } from "zod";

import { toolError } from "@/server/platform/agent/toolError";
import {
  runBoardRecipe,
  type RecipeFailureStage,
} from "@/server/platform/scrape/recipe/runRecipe";
import type { BoardRecipe } from "@/server/platform/scrape/recipe/types";
import { withScrapeSignal } from "@/server/platform/scrape/scrapeSignal";
import type { ToolErrorCode } from "@/shared/toolErrorMarker";

import type { ToolDef } from "../lib/types";

// Loose on purpose: the runner and validate.ts are the real gate, and a zod
// schema mirroring BoardRecipe would be a second copy of the format to keep in
// sync. A malformed recipe comes back as a structured error the model can fix,
// which is more useful than a parse rejection.
const parser = z.object({
  recipe: z
    .unknown()
    // Shown to the model as an object; validated by the runner, not zod.
    .meta({ type: "object" })
    .describe(
      "The candidate BoardRecipe object, exactly as you would store it.",
    ),
});

// What each stage of a failed run means for the recipe's author. Only `fetch`
// is the board's doing; every other stage is something in the recipe to change,
// and reporting those as a fetch failure sends the author off to try a
// different URL when one field was wrong.
const STAGE_ERRORS: Record<
  RecipeFailureStage,
  { code: ToolErrorCode; dedupHint: string; lead: string }
> = {
  malformed: {
    code: "INVALID_INPUT",
    dedupHint: "test_recipe:malformed",
    lead: "The recipe can't be run as written — nothing was fetched.",
  },
  fetch: {
    code: "UPSTREAM_FETCH_FAILED",
    dedupHint: "test_recipe:fetch_failed",
    lead: "The board didn't answer the request the recipe makes. The recipe's fields weren't reached.",
  },
  locate: {
    code: "INVALID_INPUT",
    dedupHint: "test_recipe:no_rows",
    lead: "The page came back fine; the recipe's LIST source found no rows in it. Fix `list` / `itemsPath` — the fields weren't reached.",
  },
  fields: {
    code: "INVALID_INPUT",
    dedupHint: "test_recipe:no_postings",
    lead: "The list source works — rows were found. A FIELD spec is what's wrong.",
  },
  validation: {
    code: "INVALID_INPUT",
    dedupHint: "test_recipe:rejected",
    lead: "The recipe produced postings and they were rejected.",
  },
};

// The board under recon is bound in by the caller rather than taken from the
// model: its URL and its company are what the gate checks postings AGAINST, and
// the run that decides whether the recipe is stored uses the same two. A model
// that could name them here could pass a test the stored recipe then fails.
export function testRecipeToolFor(board: {
  boardUrl: string;
  companyName: string;
}): ToolDef<{ recipe: unknown }> {
  return {
    name: "test_recipe",
    description:
      "Run a candidate board recipe against the live board and report what it produced: job count, sample titles, sample URLs, whether the board came back partial. Free (no LLM) and writes nothing. It SAMPLES — a small number of postings is a pass, not a truncated board. This is how you CHECK a recipe — never report one you haven't run through here. Expect to iterate. A failure says how far the run got (the request, the list source, a field, or the final checks), counts the rows it located, names the spec that found nothing, and shows one row the way a field spec sees it — so change that one thing and re-run.",
    parser,
    async handle({ recipe }, ctx) {
      const result = await withScrapeSignal(ctx.signal, () =>
        runBoardRecipe(recipe as BoardRecipe, {
          ...board,
          // Samples rather than scraping the whole board: this answers "does
          // the plan locate postings", and the caller runs it in full once
          // before storing anything.
          sample: true,
        }),
      );
      ctx.signal?.throwIfAborted();

      if (!result.ok) {
        if (result.kind === "transient") {
          return toolError(
            "RATE_LIMITED",
            `test_recipe: the board couldn't be reached right now (${result.error}). That is this minute, not the recipe — run the same recipe once more before changing anything.`,
            "test_recipe:unreachable",
          );
        }
        const stage = STAGE_ERRORS[result.stage];
        return toolError(
          stage.code,
          [
            `test_recipe: ${result.error}`,
            stage.lead,
            ...(result.detail ? [result.detail] : []),
          ].join("\n"),
          stage.dedupHint,
        );
      }

      const { jobs, diagnostics } = result.data;
      const samples = jobs
        .slice(0, 5)
        .map((j) => `- "${j.title}" → ${j.sourceUrl}`)
        .join("\n");
      const truncated =
        diagnostics?.truncatedAt != null
          ? ` The board is bigger than what came back (${diagnostics.truncatedAt} returned) — expected for a paged or capped board, and fine.`
          : "";
      const bodyLen = jobs[0]?.rawContent.length ?? 0;

      return {
        content: `test_recipe: ${jobs.length} posting${jobs.length === 1 ? "" : "s"} from ${result.data.companyName}.${truncated} First posting's body is ${bodyLen} chars.\n${samples}`,
      };
    },
  };
}
