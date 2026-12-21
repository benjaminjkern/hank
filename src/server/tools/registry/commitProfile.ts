import { z } from "zod";

import type { Entry } from "@/server/contracts";
import { runCommitProfile } from "@/server/procedures/registry/commitProfile";

import type { ToolDef } from "../lib/types";

// The searches setup can run straight into, named as the tools that enter them.
const SEARCHES_AFTER_SETUP = ["find_jobs", "find_companies"] as const;

type CommitProfileInput = {
  next?: (typeof SEARCHES_AFTER_SETUP)[number];
  direction?: string;
};

// What a passing verdict hands off to: the search the user already asked for,
// or the chooser when they asked for none.
function entryAfterSetup(input: CommitProfileInput): Entry {
  const direction = input.direction?.trim() ?? "";
  switch (input.next) {
    case "find_jobs":
      return { kind: "find_jobs", direction };
    case "find_companies":
      return { kind: "find_companies", ...(direction ? { direction } : {}) };
    default:
      return { kind: "show_whats_next" };
  }
}

export const commitProfileTool: ToolDef<CommitProfileInput> = {
  name: "commit_profile",
  affectsViewedState: true,
  // A handoff only when the verdict passes: finishing setup is what brings up
  // the chooser, or the search the user came asking for. A failing verdict
  // queues nothing, so Hank reads what's missing and keeps eliciting.
  handoff: true,
  description:
    "Close out profile setup. Call it as soon as you have what they're looking for — the role, where they can work, and a pay floor (or that they have none) — in the same reply where you say back what you'll look for; there's no separate confirmation round. It files the conversation into memory and checks the profile, then either wraps up — your turn ends, so say anything you want to say BEFORE the call and don't also call show_whats_next, find_jobs or find_companies — or comes back with what's still missing so you can ask for it. Wrapping up brings up what to do next, unless they already asked for a search: name it in `next` and it starts straight away instead. `find_jobs` when they came asking to see ROLES (\"show me data analyst jobs\", \"I just want to see jobs\"); `find_companies` when they came asking for COMPANY ideas (\"I don't have a list yet, can you suggest some?\"). Pass what they asked for as `direction`.",
  parser: z
    .object({
      next: z
        .enum(SEARCHES_AFTER_SETUP)
        .optional()
        .describe(
          "Only when they already asked for one: the search that starts once setup wraps. find_jobs for roles, find_companies for company ideas. Leave it out otherwise.",
        ),
      direction: z
        .string()
        .optional()
        .describe(
          "Only with `next`: what they asked for, in their words (role, level, place — or the kind of company). find_jobs needs it.",
        ),
    })
    .strict()
    .refine((v) => v.next !== undefined || !v.direction?.trim(), {
      message: "`direction` steers a search — name which one in `next`",
    })
    .refine((v) => v.next !== "find_jobs" || !!v.direction?.trim(), {
      message: "`next: find_jobs` needs `direction` — the roles they asked for",
    }),
  async handle(input, ctx) {
    const r = await runCommitProfile(ctx);
    if (r.committed) {
      ctx.queue(entryAfterSetup(input));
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
