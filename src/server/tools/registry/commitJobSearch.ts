// commit_job_search — settle the role search's shortlist board: picks become
// the shortlist and their companies join the watchlist, borderline roles stay
// in the role search for the next one to rank again, and passes close
// (procedures/registry/commitJobSearch.ts). The search's counterpart to
// commit_shortlist, and a handoff for the same reason: settling the board IS
// entering what follows — the card of the user's picks — and that isn't Hank's
// to narrate.

import { z } from "zod";

import { getRunningJobSearch } from "@/server/entities/jobs/jobSearch";
import { toolError } from "@/server/platform/agent/toolError";

import type { ToolDef } from "../lib/types";

export const commitJobSearchTool: ToolDef<Record<string, never>> = {
  name: "commit_job_search",
  handoff: true,
  description:
    "Lock in the role search's board — call this ONLY when the user has agreed it's right ('looks good', 'lock it in'). Picks become their shortlist and the companies behind them are added to their watchlist. Borderline roles stay in the role search and add nothing to the watchlist; the next search ranks them again. Passes are closed. Their picks come up to start on afterwards — calling this ends your turn, so say anything you want to say BEFORE it. Never commit while they're still pushing back. Takes no arguments: it reads the board.",
  parser: z.object({}),
  async handle(_input, ctx) {
    if (await getRunningJobSearch(ctx.userId)) {
      return toolError(
        "GATE_BLOCKED",
        "the role search is still adding to this board, so it can't be settled yet — nothing was changed. Tell the user it can be settled once the search is done; it leaves a note in the chat.",
        "commit_job_search:still_searching",
      );
    }
    ctx.queue({ kind: "commit_job_search" });
    return {
      content:
        "Handed off to the role search's commit. It settles the board, adds the companies behind the picks to the watchlist, and brings up the user's picks. Nothing more to do this turn — don't list any roles or companies in chat.",
    };
  },
};
