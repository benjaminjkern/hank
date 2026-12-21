import { z } from "zod";

import { runCommitProfile } from "@/server/procedures/registry/commitProfile";

import type { ToolDef } from "../lib/types";

export const commitProfileTool: ToolDef<{ direction?: string }> = {
  name: "commit_profile",
  affectsViewedState: true,
  // A handoff only when the verdict passes: finishing setup is what brings up
  // the chooser, or the role search when the user came asking for roles. A
  // failing verdict queues nothing, so Hank reads what's missing and keeps
  // eliciting.
  handoff: true,
  description:
    "Close out profile setup. Call it as soon as you have what they're looking for — the role, where they can work, and a pay floor (or that they have none) — in the same reply where you say back what you'll look for; there's no separate confirmation round. It files the conversation into memory and checks the profile, then either wraps up — your turn ends, so say anything you want to say BEFORE the call and don't also call show_whats_next or find_jobs — or comes back with what's still missing so you can ask for it. Wrapping up brings up what to do next, unless you pass `direction`: when they came asking to see ROLES (\"show me data analyst jobs\", \"I just want to see jobs\"), pass what they asked for and the role search starts straight away instead.",
  parser: z
    .object({
      direction: z
        .string()
        .optional()
        .describe(
          "Only when they came asking for roles: what they want, in their words (role, level, place). Starts the role search once setup wraps. Leave it out otherwise.",
        ),
    })
    .strict(),
  async handle(input, ctx) {
    const r = await runCommitProfile(ctx);
    if (r.committed) {
      const direction = input.direction?.trim();
      ctx.queue(
        direction
          ? { kind: "find_jobs", direction }
          : { kind: "show_whats_next" },
      );
      return { content: r.summary };
    }
    const missing = r.missing.length
      ? `still missing: ${r.missing.join(", ")}`
      : "still missing: (no specific gaps surfaced — re-check the profile and background notes)";
    const probes = r.suggestedProbes.length
      ? `\nsuggested probes:\n${r.suggestedProbes.map((p) => `- ${p}`).join("\n")}`
      : "";
    return {
      content: `${missing}${probes}\n\nFirst tell the user — in one natural sentence, framed as your own judgment about getting them good matches — that you're almost there and what you still need; then re-elicit it. Don't just fire another question, and don't mention any system, gate, or checkpoint. Don't call commit_profile again until the gap is filled.`,
    };
  },
};
