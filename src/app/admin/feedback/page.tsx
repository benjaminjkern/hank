import { prisma } from "@/server/db/prisma";
import { requireAdmin } from "@/server/platform/auth/requireAdmin";

import { AdminFeedbackView, type FeedbackRow } from "./AdminFeedbackView";

export const dynamic = "force-dynamic";

// Enough to read back through a beta's worth; older than this is in the table.
const MOST_RECENT = 500;

export default async function AdminFeedbackPage() {
  await requireAdmin();
  const rows = await prisma.feedback.findMany({
    orderBy: { createdAt: "desc" },
    take: MOST_RECENT,
    select: {
      id: true,
      createdAt: true,
      body: true,
      source: true,
      user: {
        select: {
          name: true,
          email: true,
          sessions: {
            where: { endedAt: null },
            orderBy: { startedAt: "desc" },
            take: 1,
            select: { id: true },
          },
        },
      },
    },
  });
  const feedback: FeedbackRow[] = rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt.toISOString(),
    body: r.body,
    source: r.source,
    name: r.user.name,
    email: r.user.email,
    activeSessionId: r.user.sessions[0]?.id ?? null,
  }));
  return <AdminFeedbackView feedback={feedback} />;
}
