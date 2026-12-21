import { prisma } from "@/server/db/prisma";
import type { Prisma } from "@/server/generated/prisma/client";

// Which rows a session's replay starts after: everything newer than the row
// compaction last summarized up to, or every row when it has never compacted.
// Undefined = no filter.
export async function replayWindowFilter(
  summarizedUpToMessageId: string | null | undefined,
): Promise<Prisma.DateTimeFilter | undefined> {
  if (!summarizedUpToMessageId) return undefined;
  const cutoff = await prisma.chatMessage.findUnique({
    where: { id: summarizedUpToMessageId },
    select: { createdAt: true },
  });
  return cutoff ? { gt: cutoff.createdAt } : undefined;
}
