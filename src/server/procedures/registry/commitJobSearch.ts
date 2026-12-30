// Settle the role search's board. Entered by `commit_job_search` — Hank's tool
// — or the board's own "Looks good to me".
//
// The commit is the shortlist commit, scoped to the search: picks shortlisted
// and their companies put on the watchlist and looked up, holds left in the
// search for the next one to rank again, passes closed
// (procedures/registry/commitShortlist.ts).
//
// What comes next is the picks themselves, not the general what's-next picker:
// a card suggesting the strongest pick and listing the rest, each by its
// company. Choosing one works that role. Entering its company instead would read
// the whole board and run a normal round, which is what a company page is for,
// not what "apply to my picks" asked.
//
// A board a search is still adding to can't be settled, however the commit was
// asked for: most of what's on it so far is what the search has ruled out, and
// settling would close all of that and leave the rest to land on a closed board.

import { sayUiEvents, statusEvent, widgetEvent } from "@/server/contracts";
import type { StepArgs, StepOutcome } from "@/server/contracts";
import { getRunningJobSearch } from "@/server/entities/jobs/jobSearch";
import { buildShowEvents } from "@/server/panels/showEvents";
import { procedure } from "@/server/procedures/lib/procedure";
import { runCommitShortlist } from "@/server/procedures/registry/commitShortlist";
import { loadJustAddedRoles } from "@/server/views/justAddedPicker";
import { SEARCH_SCOPE } from "@/shared/shortlistBoardScope";

export const runCommitJobSearch = procedure(
  "commit_job_search",
  async (args: StepArgs): Promise<StepOutcome> => {
    if (await getRunningJobSearch(args.userId)) {
      await args.say({
        type: "text",
        text: "I'm still adding to that board: the search isn't done yet. I'll leave a note here when it is, and we can settle it then.",
      });
      return {};
    }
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
          ...(result.setAside > 0
            ? [`${result.setAside} kept in your role search`]
            : []),
          ...(result.closed > 0 ? [`${result.closed} closed`] : []),
        ].join(", ") + ".",
      ),
    );
    const card = await loadJustAddedRoles(args.userId, result.pickedJobIds);
    // Nothing picked, nothing to start on: the general picker is what's left.
    if (card.roles.length === 0) {
      return { next: { kind: "show_whats_next" }, ended: "job_search" };
    }
    await args.say(widgetEvent("just_added_picker", card));
    return { ended: "job_search" };
  },
);
