import { z } from "zod";

import { sayUiEvents, statusEvent } from "@/server/contracts";
import { buildShortlistBoardEvents } from "@/server/panels/showEvents";
import { toolError } from "@/server/platform/agent/toolError";
import { renderShortlistBoardText } from "@/server/views/shortlistBoard";
import { SEARCH_SCOPE } from "@/shared/shortlistBoardScope";

import type { ToolDef } from "../lib/types";

// show_job_search — put the role search's shortlist board on the user's screen
// and read it back in full. The search's show_shortlist_board: display + read,
// starts no work, changes no state.
export const showJobSearchTool: ToolDef<Record<string, never>> = {
  name: "show_job_search",
  affectsViewedState: false,
  description:
    "Put the role search's board on the user's screen (right panel) and read back every tier — the roles find_jobs turned up across companies, each with its stance and reason. Use it to pick that negotiation back up or to answer questions about it. Pure display + read: starts no work, changes nothing.",
  parser: z.object({}),
  async handle(_input, ctx) {
    const { events, board } = await buildShortlistBoardEvents(
      ctx.userId,
      SEARCH_SCOPE,
    );
    if (!board) {
      return toolError(
        "ENTITY_NOT_FOUND",
        "there's no role search waiting to be settled — find_jobs starts one",
        "show_job_search:no_open_search",
      );
    }
    await sayUiEvents(ctx.say, events);
    await ctx.say(statusEvent("Pulled up the board from your role search."));
    return {
      content: `Put the role search's board on the user's screen.\n\n${renderShortlistBoardText(board, { full: true })}`,
    };
  },
};
