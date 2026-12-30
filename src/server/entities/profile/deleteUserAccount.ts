import { prisma } from "@/server/db/prisma";
import { userHasActiveRun } from "@/server/platform/agent/activeRuns";
import { userHasBackgroundRun } from "@/server/platform/runs/backgroundRun";

// Remove an account and everything recorded about its owner: the chat, the
// profile and résumé, every company / role / opportunity / contact it tracked,
// uploaded files, and the run captures that hold copies of all of that (usage
// rows, traces, sub-agent runs, audit notes). What "delete my data" means here.
//
// Companies and jobs themselves stay — they're shared rows describing public
// postings, not this person.
//
// The order is the foreign keys': most of these tables RESTRICT a delete of
// their parent, and three (TokenUsage, RunTrace, SubAgentRun) carry a bare
// `userId` with no key at all, so nothing would ever cascade to them.

export type DeleteUserAccountResult =
  { ok: true } | { ok: false; reason: "not_found" | "is_admin" | "run_active" };

export async function deleteUserAccount(
  userId: string,
): Promise<DeleteUserAccountResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { isAdmin: true },
  });
  if (!user) return { ok: false, reason: "not_found" };
  // An admin is removed by demoting them first — a deliberate second step for
  // the one deletion that can lock everyone out of /admin.
  if (user.isAdmin) return { ok: false, reason: "is_admin" };
  // A live run, in the chat or behind it, would keep writing rows for a user
  // that no longer exists.
  if (userHasActiveRun(userId) || (await userHasBackgroundRun(userId))) {
    return { ok: false, reason: "run_active" };
  }

  await prisma.$transaction(
    async (tx) => {
      // Notes and events hang off a session as well as a user, and the session
      // is the stricter key — so match either.
      const ofUser = { OR: [{ userId }, { session: { userId } }] };
      await tx.adminNote.deleteMany({ where: ofUser });
      await tx.clientEvent.deleteMany({ where: ofUser });
      await tx.attachment.deleteMany({ where: { userId } });
      await tx.chatMessage.deleteMany({ where: { session: { userId } } });
      await tx.chatSession.deleteMany({ where: { userId } });
      await tx.memoryNote.deleteMany({ where: { userId } });
      await tx.opportunity.deleteMany({ where: { userId } });
      await tx.contact.deleteMany({ where: { userId } });
      await tx.jobInteraction.deleteMany({ where: { userId } });
      await tx.companyEvent.deleteMany({ where: { userId } });
      await tx.companyInteraction.deleteMany({ where: { userId } });
      await tx.resume.deleteMany({ where: { userId } });
      await tx.tokenUsage.deleteMany({ where: { userId } });
      await tx.runTrace.deleteMany({ where: { userId } });
      await tx.subAgentRun.deleteMany({ where: { userId } });
      // Takes the sign-in rows, push subscriptions, company suggestions,
      // reminders, background runs and feedback with it — those cascade.
      await tx.user.delete({ where: { id: userId } });
    },
    // A long-lived account is thousands of message rows; the default 5s is for
    // a handful of statements over a few rows each.
    { timeout: 60_000 },
  );
  return { ok: true };
}
