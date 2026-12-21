// A posting came down: stamp Job.closedAt and move every user's open row for it
// to DELISTED, with a DELISTED JobEvent on each. Job.closedAt is a fact about
// the posting rather than about one user, so there is no userId filter — every
// user watching it gets the change in the same pass.

import { prisma } from "@/server/db/prisma";
import {
  EventSource,
  JobEventType,
  JobInteractionStatus,
} from "@/server/generated/prisma/client";

// Only the statuses nothing has happened on yet. An application in flight, an
// interview, or a close keeps its state: the posting coming down says nothing
// about any of them.
const DELIST_STATUSES = [
  JobInteractionStatus.NEW,
  JobInteractionStatus.SCANNED,
  JobInteractionStatus.SHORTLISTED,
  JobInteractionStatus.DEFERRED,
];

export async function delistJobs(args: {
  jobIds: string[];
  closedAt: Date;
}): Promise<void> {
  if (args.jobIds.length === 0) return;
  // Read before the flip: updateMany returns no ids, and each row needs its
  // own event.
  const affected = await prisma.jobInteraction.findMany({
    where: { jobId: { in: args.jobIds }, status: { in: DELIST_STATUSES } },
    select: { id: true },
  });
  await prisma.job.updateMany({
    where: { id: { in: args.jobIds } },
    data: { closedAt: args.closedAt },
  });
  if (affected.length === 0) return;
  // Flip and event commit together, so a status can't strand without its event.
  await prisma.$transaction([
    prisma.jobInteraction.updateMany({
      where: { id: { in: affected.map((a) => a.id) } },
      data: {
        status: JobInteractionStatus.DELISTED,
        // Clear-on-transition: a role that came down can't still carry a
        // shortlist stance from the round it was proposed in.
        agentVerdict: null,
        userVerdict: null,
        placementVerdict: null,
        agentReason: null,
        stanceAt: null,
      },
    }),
    prisma.jobEvent.createMany({
      data: affected.map((a) => ({
        jobInteractionId: a.id,
        type: JobEventType.DELISTED,
        occurredAt: args.closedAt,
        source: EventSource.CHAT_EXTRACTED,
      })),
    }),
  ]);
}
