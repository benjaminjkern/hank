import { prisma } from "@/server/db/prisma";
import { Prisma } from "@/server/generated/prisma/client";
import { requireAdmin } from "@/server/platform/auth/requireAdmin";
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
    todaySpend,
    userCount,
    recentRuns,
    boardReaders,
    feedbackThisWeek,
  ] = await Promise.all([
    prisma.adminNote.count({ where: { dismissed: false } }),
    prisma.company.count({ where: { deletionRecommendedAt: { not: null } } }),
    prisma.job.count({ where: { deletionRecommendedAt: { not: null } } }),
    prisma.tokenUsage.aggregate({
      where: { createdAt: { gte: startOfToday } },
      _sum: { costUsd: true },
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

  const todayCost = todaySpend._sum.costUsd ?? 0;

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
