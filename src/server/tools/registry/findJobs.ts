// find_jobs — search for open roles without picking companies first. Hands off
// to procedures/registry/findJobs.ts, which starts the role search in the
// background: it searches company job boards, confirms each posting is still
// listed, reads the new ones in full, puts what fits on the role search's
// shortlist board, and leaves a note in the chat. No company joins the watchlist
// until the user settles that board (commit_job_search), and then only the
// companies behind the roles they pick.
//
// The company path (find_companies → walkthroughs) stays the default; this is
// for a user who asks for roles. `direction` is the one steering channel, and
// a push-back on the results is a re-run with what they said as the direction.

import { z } from "zod";

import { getRunningJobSearch } from "@/server/entities/jobs/jobSearch";
import { toolError } from "@/server/platform/agent/toolError";

import type { ToolDef } from "../lib/types";

export const findJobsTool: ToolDef<{ direction: string }> = {
  name: "find_jobs",
  affectsViewedState: false,
  handoff: true,
  description:
    'Search for open roles across companies and put the ones that fit on a shortlist board, for a user who wants to look at ROLES rather than pick companies first — "show me data analyst jobs in Chicago", "find me remote SRE roles", "I just want to see jobs". It searches company job boards, checks every posting is still open, reads the new ones in full against their profile, and ranks them; the user then marks the board up like any shortlist, and settling it (commit_job_search) adds the companies behind the roles they pick to their watchlist; the maybes stay in the role search for the next one. **It runs in the background**: it takes a few minutes, the user can keep talking to you meanwhile, and a note with a link to the board lands in the chat when it\'s done. Only one runs at a time; to start a different one, call stop_job_search first. `direction` is what they asked for, in their words — role, level, place, anything else they said. **A reaction to the results is a re-run, not something to reply to:** "these are all too senior", "anything in Austin?", "more like the second one" → call this again with what they said folded into the direction; the new roles join the same board. If they want companies to track rather than roles, that is find_companies. Say a short line before calling ("On it.") — calling this ends your turn, and the search\'s own line says how long it takes. Don\'t list roles in chat.',
  parser: z.object({
    direction: z
      .string()
      .describe(
        "What roles they want, in their words: the role or title, the level, the place or 'remote', and anything else they said. Plain language — no internal terms.",
      ),
  }),
  async handle(input, ctx) {
    const running = await getRunningJobSearch(ctx.userId);
    if (running) {
      return toolError(
        "STATE_CONFLICT",
        `a role search is already running (${running.label}) and only one runs at a time, so this one wasn't started. If the user wants this one instead, call stop_job_search and then find_jobs again; otherwise tell them the first one is still going and will leave a note when it's done.`,
        "find_jobs:already_running",
      );
    }
    ctx.queue({ kind: "find_jobs", direction: input.direction });
    return {
      content:
        "Handed off to the role search. It runs in the background while the user carries on, and leaves a note in the chat with a link to the board when it's done (or says so if nothing new turned up). You have no results yet, so don't describe any. Nothing more to do this turn.",
    };
  },
};
