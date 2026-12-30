// The strip above the message box: what's running in the background for this
// user. Feeds GET /api/session and the poll on GET /api/background-runs.
//
// A run stays on it until its note is in the chat, not just until it ends. The
// client reloads the chat when a run leaves this list, so leaving it has to mean
// the note is there to load, and a run that ends while Hank is replying leaves
// its note only once he's done.

import { listAwaitedBackgroundRuns } from "@/server/platform/runs/backgroundRun";
import type { BackgroundRunView } from "@/shared/views/backgroundRunStrip";

export async function loadBackgroundRunStrip(
  userId: string,
): Promise<BackgroundRunView[]> {
  const awaited = await listAwaitedBackgroundRuns(userId);
  return awaited.map((run) => ({
    id: run.id,
    label: run.label,
    progress: run.progress,
    startedAt: run.startedAt.toISOString(),
  }));
}
