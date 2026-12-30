// Write the notes finished background runs left for a chat (BackgroundRun.note)
// into its transcript, each as an assistant row of its own.
//
// A note is only ever written while no chat run is under way. In the middle of
// one it could land after the user's message, so the transcript ends on the note
// and Hank has nothing to answer, or between a tool call and its result. That
// leaves two callers: the chat run itself, before its first row and after its
// last (`deliverBackgroundNotes`), and anyone else, who has to find the chat idle
// (`deliverBackgroundNotesIfIdle`).

import { prisma } from "@/server/db/prisma";
import {
  BackgroundRunStatus,
  Prisma,
  Role,
} from "@/server/generated/prisma/client";
import { writeBetweenRuns } from "@/server/platform/agent/activeRuns";
import { nowMs } from "@/shared/utils/now";

// Only the caller holding the session's run may call this. Safe to call again,
// or twice at once: a note is claimed and written in one transaction, so it
// lands once.
export async function deliverBackgroundNotes(sessionId: string): Promise<void> {
  const owed: Prisma.BackgroundRunWhereInput = {
    sessionId,
    status: { not: BackgroundRunStatus.RUNNING },
    notedAt: null,
    note: { not: Prisma.DbNull },
  };
  // Every message asks, and almost none is owed one.
  const any = await prisma.backgroundRun.findFirst({
    where: owed,
    select: { id: true },
  });
  if (!any) return;
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.backgroundRun.updateManyAndReturn({
      where: owed,
      data: { notedAt: new Date(nowMs()) },
      select: { runId: true, note: true, finishedAt: true },
    });
    const inOrder = claimed.sort(
      (a, b) => (a.finishedAt?.getTime() ?? 0) - (b.finishedAt?.getTime() ?? 0),
    );
    const writtenAt = nowMs();
    await tx.chatMessage.createMany({
      data: inOrder.map((run, i) => ({
        sessionId,
        role: Role.ASSISTANT,
        content: run.note as Prisma.InputJsonValue,
        // The background run's own id, which is what lists it in /admin/runs.
        runId: run.runId,
        // Rows read back in time order, so two notes need two times.
        createdAt: new Date(writtenAt + i),
      })),
    });
  });
}

// For a caller outside any chat run. Writes nothing while one holds the
// session: that run delivers the note itself when it ends.
export async function deliverBackgroundNotesIfIdle(
  sessionId: string,
): Promise<void> {
  await writeBetweenRuns(sessionId, () => deliverBackgroundNotes(sessionId));
}
