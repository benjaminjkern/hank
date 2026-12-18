import { z } from "zod";

import { readSnippedText } from "@/server/agent/session";
import { toolError } from "@/server/platform/agent/toolError";

import type { ToolDef } from "../lib/types";

export const readSnippedTool: ToolDef<{ snip: string }> = {
  name: "read_snipped",
  affectsViewedState: false,
  description:
    'Get back the full text of something from earlier in this conversation that now shows as a "[Snipped …]" note: a job posting, a memory note, a long message the user sent. Returns it exactly as it first arrived. A memory note or posting may have changed since; for its current version, read it again with its own tool.',
  parser: z.object({
    snip: z
      .string()
      .describe(
        'The id the "[Snipped …]" note gives, copied exactly (it looks like "cm…:0").',
      ),
  }),
  async handle({ snip }, ctx) {
    const text = await readSnippedText(ctx.sessionId, snip);
    if (text === null) {
      return toolError(
        "ENTITY_NOT_FOUND",
        `nothing snipped under "${snip}" in this conversation. Copy the id exactly as the [Snipped …] note gives it.`,
        "read_snipped:not_found:snip",
      );
    }
    return { content: text };
  },
};
