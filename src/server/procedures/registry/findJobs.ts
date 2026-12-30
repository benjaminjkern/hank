// Start a role search. Entered by `find_jobs` — Hank's tool, or commit_profile
// when the user came asking for roles; `direction` is what they asked for.
//
// Only the start happens in the chat: the check that their profile says enough
// to judge a role against, since coming up short hands to Hank to ask. The
// search itself (jobSearch/) runs in the background and leaves a note when it's
// done, so this says so and the message ends.

import { statusEvent } from "@/server/contracts";
import type { StepArgs, StepOutcome } from "@/server/contracts";
import {
  createJobSearch,
  deleteJobSearch,
  JOB_SEARCH_KIND,
} from "@/server/entities/jobs/jobSearch";
import { startBackgroundRun } from "@/server/procedures/lib/backgroundRuns";
import { procedure } from "@/server/procedures/lib/procedure";
import { runProfileEnrichmentGate } from "@/server/procedures/registry/profileEnrichmentGate";
import { truncate } from "@/shared/utils/text";

// Said when the profile can't yet judge a role against: Hank asks for what's
// missing, then searches.
const PROFILE_GAP_NUDGE =
  "(The user asked to search for roles, but their profile doesn't say enough yet to judge a role against — what they're after, where, and their floor. Ask for what's missing in one message and write it down. Then, if you're still setting up their profile, call commit_profile with what they asked for as the direction — the search starts when it passes; otherwise call find_jobs again.)";

const MAX_LABEL_CHARS = 80;

export const runFindJobs = procedure(
  "find_jobs",
  async (args: StepArgs & { direction: string }): Promise<StepOutcome> => {
    // The search bar: roles get judged against what they're looking for.
    const verdict = await runProfileEnrichmentGate({ ...args, bar: "search" });
    if (!verdict.ready) {
      return {
        next: {
          kind: "hank",
          nudge: PROFILE_GAP_NUDGE,
          profileGaps: {
            missing: verdict.missing,
            suggestedProbes: verdict.suggestedProbes,
          },
        },
      };
    }

    const jobSearchId = await createJobSearch({
      userId: args.userId,
      sessionId: args.sessionId,
      direction: args.direction,
    });
    const started = await startBackgroundRun({
      userId: args.userId,
      sessionId: args.sessionId,
      timeZone: args.timeZone,
      kind: JOB_SEARCH_KIND,
      input: { jobSearchId, direction: args.direction },
      label: `Role search: ${truncate(args.direction, MAX_LABEL_CHARS)}`,
    });
    if (!started.ok) {
      await deleteJobSearch(jobSearchId);
      await args.say({
        type: "text",
        text: `I'm still on the last one (${started.running.label}), and I can only run one role search at a time. I'll leave a note here when it's done. If you'd rather have this one instead, tell me and I'll stop it.`,
      });
      return {};
    }
    await args.say(
      statusEvent(
        "Started your role search. It takes a few minutes, and I'll leave a note here when it's done.",
      ),
    );
    return {};
  },
);
