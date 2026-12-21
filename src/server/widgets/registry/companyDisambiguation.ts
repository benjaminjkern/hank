// The user resolved a name collision the board hunt flagged while adding
// companies: commit each chosen board, then offer what landed to start on —
// the same card the discovery commit ends on, since this is the tail of the
// same add. Typed equivalent: update_company with the right careers URL, then
// enrich_companies.

import { widgetEvent } from "@/server/contracts";
import type { StepOutcome } from "@/server/contracts";
import { runDisambiguationResolution } from "@/server/procedures/registry/enrichCompanies";
import { loadJustAddedCompanies } from "@/server/views/justAddedPicker";

import { parseCompanyDisambiguationSubmission } from "../parse";

import type { WidgetAnswerDef } from "./types";

type DisambiguationAnswer = NonNullable<
  ReturnType<typeof parseCompanyDisambiguationSubmission>
>;

export const companyDisambiguationAnswer: WidgetAnswerDef<DisambiguationAnswer> =
  {
    parse: parseCompanyDisambiguationSubmission,
    answer: async (submission, args): Promise<StepOutcome> => {
      const added = await runDisambiguationResolution({
        ...args,
        resolved: submission.resolved,
      });
      await args.say(
        widgetEvent(
          "just_added_picker",
          await loadJustAddedCompanies(
            added.map((c) => c.companyId),
            0,
          ),
        ),
      );
      return {};
    },
  };
