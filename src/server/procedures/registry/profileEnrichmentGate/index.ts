// "Is the profile ready for this step?" — the one place that question is
// answered, for either bar (see entities/profile/profileInventory.ts):
//   search — runWhatsNext's rung 0 and runCommitProfile's pass gate;
//   apply  — runWorkOnJob, before it drafts anything.
//
// Three steps, and every caller needs all three, which is why they live here
// rather than being spelled per caller:
//   1. the deterministic length pre-gate for that bar, applied to the slots the
//      loader just read — an obviously-ready profile never reaches the LLM;
//   2. the profileEnrichmentCheck sub-agent on everything else;
//   3. the conservative default when that call FAILS: not ready. Asking the
//      user one more thing is cheap; a search or a draft built on a hollow
//      profile isn't. Hank can still ask without a specific `missing` list.

import {
  READY_BY_LENGTH,
  type ProfileBar,
} from "@/server/entities/profile/profileInventory";
import type { RunContext } from "@/server/platform/runContext";
import { procedure } from "@/server/procedures/lib/procedure";
import { runSubAgent } from "@/server/subagents/lib/runSubAgent";
import {
  profileEnrichmentCheckSubAgent,
  type ProfileEnrichmentVerdict,
} from "@/server/subagents/registry/profileEnrichmentCheck";

import { loadProfileEnrichmentCheckInput } from "./loadProfileEnrichmentCheckInput";

export const runProfileEnrichmentGate = procedure(
  "profile_enrichment_gate",
  async (
    args: RunContext & { bar: ProfileBar },
  ): Promise<ProfileEnrichmentVerdict> => {
    // One read serves both steps: the length pre-gate is a rule over the same
    // slots the sub-agent would be handed, so an obviously-ready profile costs a
    // memory read and no LLM call.
    const input = await loadProfileEnrichmentCheckInput(args.userId, args.bar);
    if (READY_BY_LENGTH[args.bar](input.inventory)) return { ready: true };

    const result = await runSubAgent(
      profileEnrichmentCheckSubAgent,
      input,
      args,
    );
    if (!result.ok) return { ready: false, missing: [], suggestedProbes: [] };
    return result.output;
  },
  { summarize: (r) => (r.ready ? "ready" : "not ready") },
);
