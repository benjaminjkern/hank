import { prisma } from "@/server/db/prisma";
import { Prisma } from "@/server/generated/prisma/client";
import { requireAdmin } from "@/server/platform/auth/requireAdmin";
import { costOf } from "@/server/platform/runs/pricing";
import { money } from "@/shared/utils/format";

import { AdminIndexView } from "./AdminIndexView";

export const dynamic = "force-dynamic";

export default async function AdminIndexPage() {
  await requireAdmin();

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const dayAgo = new Date(startOfToday.getTime() - 24 * 60 * 60 * 1000);
  const weekAgo = new Date(startOfToday.getTime() - 7 * 24 * 60 * 60 * 1000);

  const [
    openNotes,
    companyRecs,
    jobRecs,
    todayRows,
    userCount,
    recentRuns,
    boardReaders,
    feedbackThisWeek,
  ] = await Promise.all([
    prisma.adminNote.count({ where: { dismissed: false } }),
    prisma.company.count({ where: { deletionRecommendedAt: { not: null } } }),
    prisma.job.count({ where: { deletionRecommendedAt: { not: null } } }),
    prisma.tokenUsage.findMany({
      where: { createdAt: { gte: startOfToday } },
      select: {
        model: true,
        inputTokens: true,
        outputTokens: true,
        cacheCreationInputTokens: true,
        cacheReadInputTokens: true,
        webSearchRequests: true,
      },
    }),
    prisma.user.count(),
    // Distinct runIds seen in the last 24h — the run-tree inspector's headline.
    prisma.chatMessage.findMany({
      where: { runId: { not: null }, createdAt: { gte: dayAgo } },
      select: { runId: true },
      distinct: ["runId"],
    }),
    prisma.boardReader.count({ where: { recipe: { not: Prisma.DbNull } } }),
    prisma.feedback.count({ where: { createdAt: { gte: weekAgo } } }),
  ]);

  const todayCost = todayRows.reduce((acc, r) => acc + costOf(r), 0);

  return (
    <AdminIndexView
      openNotes={openNotes}
      deletionRecs={companyRecs + jobRecs}
      todayCostLabel={money(todayCost)}
      userCount={userCount}
      runsLast24h={recentRuns.length}
      boardReaders={boardReaders}
      feedbackThisWeek={feedbackThisWeek}
    />
  );
}
