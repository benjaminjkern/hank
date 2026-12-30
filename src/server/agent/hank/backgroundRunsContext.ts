// Per-turn note of what's running in the background, so Hank can say how it's
// going when asked and doesn't promise what it found before it's found anything.
// He hears that one finished the way the user does: its note is in the chat.

import { listRunningBackgroundRuns } from "@/server/platform/runs/backgroundRun";
import { nowMs } from "@/shared/utils/now";

export async function loadHankBackgroundRunsContext(
  userId: string,
): Promise<string | undefined> {
  const running = await listRunningBackgroundRuns(userId);
  if (running.length === 0) return undefined;
  return [
    "# Running in the background right now",
    ...running.map((run) => {
      const minutes = Math.floor((nowMs() - run.startedAt.getTime()) / 60_000);
      const since =
        minutes < 1
          ? "started less than a minute ago"
          : `started ${minutes} minute${minutes === 1 ? "" : "s"} ago`;
      return `- ${run.label} — ${since}.${run.progress ? ` Last thing it was doing: "${run.progress}"` : ""}`;
    }),
    "",
    "It carries on while you and the user talk about anything else, and it leaves its own note in this chat when it's done. Until that note is in the conversation there are NO results: don't say or guess what it found, how many roles there are, or that it's nearly finished. If they ask how it's going, say what it was last doing. Don't bring it up otherwise; they can see it above the message box.",
    "The role search's board can't be settled while it runs. `stop_job_search` ends it early, and is also the first step when they want a different search instead.",
  ].join("\n");
}
