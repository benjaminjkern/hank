// The roles an earlier search held stay on the search's board, and the next
// search ranks them again. Nothing else reads their boards, because their
// companies aren't on the watchlist. So before a search ranks them, confirm
// each is still listed and delist the ones whose board says they came down. A
// posting nobody could reach stays as it is: that proves nothing either way.

import { prisma } from "@/server/db/prisma";
import { delistJobs } from "@/server/entities/jobs/delistJobs";
import { boardScopeWhere } from "@/server/entities/jobs/shortlistPool";
import {
  JobDeferReason,
  JobInteractionStatus,
} from "@/server/generated/prisma/client";
import type { RunContext } from "@/server/platform/runContext";
import {
  readPostings,
  resolvePostingUrl,
  type PostingRef,
} from "@/server/platform/scrape";
import { SEARCH_SCOPE } from "@/shared/shortlistBoardScope";
import { nowDate } from "@/shared/utils/now";

// Returns how many came down.
export async function recheckHeldRoles(args: RunContext): Promise<number> {
  const held = await prisma.jobInteraction.findMany({
    where: {
      userId: args.userId,
      ...boardScopeWhere(SEARCH_SCOPE),
      status: JobInteractionStatus.DEFERRED,
      deferReason: JobDeferReason.OUTRANKED,
      job: { closedAt: null },
    },
    select: { job: { select: { id: true, sourceUrl: true } } },
  });
  const jobOf = new Map<PostingRef, string>();
  for (const { job } of held) {
    const ref = job.sourceUrl ? resolvePostingUrl(job.sourceUrl) : null;
    if (ref) jobOf.set(ref, job.id);
  }
  if (jobOf.size === 0) return 0;

  const reads = await readPostings([...jobOf.keys()], { signal: args.signal });
  const gone = reads.flatMap(({ ref, read }) => {
    const jobId = jobOf.get(ref);
    return read.status === "gone" && jobId ? [jobId] : [];
  });
  await delistJobs({ jobIds: gone, closedAt: nowDate() });
  return gone.length;
}
