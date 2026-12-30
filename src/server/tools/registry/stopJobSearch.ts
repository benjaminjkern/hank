// stop_job_search — end the role search running in the background
// (find_jobs starts it). Not a handoff: it's a mutation, and "stop that one and
// look for this instead" is this call followed by find_jobs in one turn.

import { z } from "zod";

import { statusEvent } from "@/server/contracts";
import { getRunningJobSearch } from "@/server/entities/jobs/jobSearch";
import { toolError } from "@/server/platform/agent/toolError";
import { stopBackgroundRun } from "@/server/procedures/lib/backgroundRuns";

import type { ToolDef } from "../lib/types";

export const stopJobSearchTool: ToolDef<Record<string, never>> = {
  name: "stop_job_search",
  affectsViewedState: true,
  description:
    "Stop the role search that's running in the background. Call it when the user asks to stop or cancel the search, or before find_jobs when they want a different one instead (one runs at a time). The roles it had saved stay in the role search, unranked, and the next search reads them first. Doesn't end your turn. Takes no arguments.",
  parser: z.object({}),
  async handle(_input, ctx) {
    const running = await getRunningJobSearch(ctx.userId);
    const stopped = running
      ? await stopBackgroundRun(ctx.userId, running.id, [
          // Hank tells the user himself, in the reply he's writing.
          {
            type: "pipeline_activity",
            text: `The role search was stopped before it finished (${running.label}).`,
          },
        ])
      : null;
    if (!stopped) {
      return toolError(
        "STATE_CONFLICT",
        "no role search is running, so there was nothing to stop. If one just finished, its note is in the chat or about to be.",
        "stop_job_search:not_running",
      );
    }
    await ctx.say(statusEvent("Stopped your role search."));
    return {
      content: `Stopped the role search (${stopped.label}). The roles it had saved stay in the role search, not ranked yet; the next find_jobs reads them first.`,
    };
  },
};
