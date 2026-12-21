// commit_job_search — settle the role search's shortlist board: picks become
// the shortlist, borderline roles are set aside, passes close, and the
// companies behind the picks and holds join the watchlist
// (procedures/registry/commitJobSearch.ts). The search's counterpart to
// commit_shortlist, and a handoff for the same reason: settling the board IS
// entering what follows — the what's-next chooser with the picked roles on it —
// and that isn't Hank's to narrate.

import { z } from "zod";

import type { ToolDef } from "../lib/types";

export const commitJobSearchTool: ToolDef<Record<string, never>> = {
  name: "commit_job_search",
  handoff: true,
  description:
    "Lock in the role search's board — call this ONLY when the user has agreed it's right ('looks good', 'lock it in'). Picks become their shortlist, borderline roles are set aside (reversible), passes are closed, and the companies behind the picks and the held roles are added to their watchlist; companies behind passes alone are not. Their picks come up to choose from on their own afterwards — calling this ends your turn, so say anything you want to say BEFORE it. Never commit while they're still pushing back. Takes no arguments: it reads the board.",
  parser: z.object({}),
  handle(_input, ctx) {
    ctx.queue({ kind: "commit_job_search" });
    return Promise.resolve({
      content:
        "Handed off to the role search's commit. It settles the board, adds the kept companies to the watchlist, and brings up the user's picks. Nothing more to do this turn — don't list any roles or companies in chat.",
    });
  },
};
