import { headers } from "next/headers";

import { prisma } from "@/server/db/prisma";
import { requireAdmin } from "@/server/platform/auth/requireAdmin";
import {
  feedbackCallUrl,
  serverKeyAccess,
  waitingForServerKeySince,
} from "@/server/platform/deployment";
import {
  loadServerKeySpendByUser,
  TRIAL_BUDGET_USD,
} from "@/server/platform/runs/serverKeyBudget";
import { nowMs } from "@/shared/utils/now";

import { AdminUsersView, type AdminUserRow } from "./AdminUsersView";
import { followUpDue } from "./followUp";

export const dynamic = "force-dynamic";

// Where the invite tells people to sign in: this deployment, as the admin
// reached it.
async function appUrl(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost";
  const proto =
    h.get("x-forwarded-proto") ??
    (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

export default async function AdminUsersPage() {
  await requireAdmin();
  const [rows, spendByUser, url] = await Promise.all([
    prisma.user.findMany({
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        email: true,
        name: true,
        isAdmin: true,
        canUseServerKey: true,
        accessRequestedAt: true,
        serverKeyGrantedAt: true,
        termsAcceptedVersion: true,
        serverKeyBudgetUsd: true,
        inviteEmailedAt: true,
        followUpEmailedAt: true,
        anthropicKeyHint: true,
        anthropicKeyUpdatedAt: true,
        createdAt: true,
        _count: { select: { feedback: true } },
        // Most-recent non-ended session — the "live" one. Inspect-session
        // affordance on the row links here directly; older sessions are
        // reachable via the session pills in /admin/notes and /admin/usage.
        sessions: {
          where: { endedAt: null },
          orderBy: { startedAt: "desc" },
          take: 1,
          select: { id: true },
        },
      },
    }),
    loadServerKeySpendByUser(),
    appUrl(),
  ]);
  const now = nowMs();
  const users: AdminUserRow[] = rows.map((r) => {
    const usage = spendByUser.get(r.id);
    const spentUsd = usage?.spentUsd ?? 0;
    const lastUsedAt = usage?.lastUsedAt ?? null;
    const budgetSpent =
      r.serverKeyBudgetUsd !== null && spentUsd >= r.serverKeyBudgetUsd;
    return {
      id: r.id,
      email: r.email,
      name: r.name,
      isAdmin: r.isAdmin,
      canUseServerKey: r.canUseServerKey,
      waitingSince: waitingForServerKeySince(r)?.toISOString() ?? null,
      termsPending: serverKeyAccess(r) === "terms_pending",
      budgetUsd: r.serverKeyBudgetUsd,
      spentUsd,
      budgetSpent,
      lastUsedAt: lastUsedAt?.toISOString() ?? null,
      inviteEmailedAt: r.inviteEmailedAt?.toISOString() ?? null,
      followUpEmailedAt: r.followUpEmailedAt?.toISOString() ?? null,
      followUpDue: followUpDue(
        {
          inviteEmailedAt: r.inviteEmailedAt,
          followUpEmailedAt: r.followUpEmailedAt,
          lastUsedAt,
          feedbackCount: r._count.feedback,
          budgetSpent,
        },
        now,
      ),
      feedbackCount: r._count.feedback,
      keyHint: r.anthropicKeyHint,
      keyUpdatedAt: r.anthropicKeyUpdatedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      activeSessionId: r.sessions[0]?.id ?? null,
    };
  });
  return (
    <AdminUsersView
      users={users}
      trialBudgetUsd={TRIAL_BUDGET_USD}
      appUrl={url}
      callUrl={feedbackCallUrl}
    />
  );
}
