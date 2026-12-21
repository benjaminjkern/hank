// Settle the role search's board. Entered by `commit_job_search` — Hank's tool
// — or the board's own "Looks good to me".
//
// The commit is the shortlist commit, scoped to the search: picks shortlisted,
// holds set aside, passes closed, and the companies behind the picks and holds
// put on the watchlist and looked up (procedures/registry/commitShortlist.ts).
//
// What comes next is the what's-next chooser, where a pick at a company whose
// board nobody has read yet shows up as the ROLE: picking it works that role.
// Entering the company instead reads its whole board and runs a normal round,
// which is what a company page is for, not what "apply to my picks" asked.

import { sayUiEvents, statusEvent } from "@/server/contracts";
import type { StepArgs, StepOutcome } from "@/server/contracts";
import { buildShowEvents } from "@/server/panels/showEvents";
import { procedure } from "@/server/procedures/lib/procedure";
import { runCommitShortlist } from "@/server/procedures/registry/commitShortlist";
import { SEARCH_SCOPE } from "@/shared/shortlistBoardScope";

export const runCommitJobSearch = procedure(
  "commit_job_search",
  async (args: StepArgs): Promise<StepOutcome> => {
    const result = await runCommitShortlist({
      ...args,
      scope: SEARCH_SCOPE,
      boardName: "role search",
    });
    if (!result.ok) {
      await args.say({
        type: "text",
        text: "There's no role search waiting to be settled.",
      });
      return {};
    }
    // The board closed with the commit; nothing on it is left to decide.
    await sayUiEvents(args.say, (await buildShowEvents(args.userId)).events);
    await args.say(
      statusEvent(
        [
          `${result.picked} to apply to`,
          ...(result.setAside > 0 ? [`${result.setAside} held`] : []),
          ...(result.closed > 0 ? [`${result.closed} closed`] : []),
        ].join(", ") + ".",
      ),
    );
    return { next: { kind: "show_whats_next" }, ended: "job_search" };
  },
);
