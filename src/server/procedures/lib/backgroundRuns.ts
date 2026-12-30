// Everything that can run in the background, by the kind its BackgroundRun row
// is filed under, bound to the runner (platform/runs/backgroundRun.ts). Starting
// one, stopping one, and picking one up after a restart all look the kind up
// here, so what resumes a run is always what started it.

import { deliverBackgroundNotesIfIdle } from "@/server/agent/session";
import { JOB_SEARCH_KIND } from "@/server/entities/jobs/jobSearch";
import { createBackgroundRuns } from "@/server/platform/runs/backgroundRun";
import { jobSearchBackgroundKind } from "@/server/procedures/registry/jobSearch/backgroundKind";

export const {
  startBackgroundRun,
  stopBackgroundRun,
  resumeLapsedBackgroundRuns,
} = createBackgroundRuns({
  kinds: { [JOB_SEARCH_KIND]: jobSearchBackgroundKind },
  deliverNotes: deliverBackgroundNotesIfIdle,
});
