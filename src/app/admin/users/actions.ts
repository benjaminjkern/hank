"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/server/db/prisma";
import {
  deleteUserAccount,
  type DeleteUserAccountResult,
} from "@/server/entities/profile/deleteUserAccount";
import { requireAdmin } from "@/server/platform/auth/requireAdmin";
import {
  grantServerKeyAccess,
  revokeServerKeyAccess,
} from "@/server/platform/llm/grantServerKeyAccess";
import { nowDate } from "@/shared/utils/now";

// A budget is dollars of LLM spend for one person; anything outside this is a
// typo, not a decision.
const MAX_BUDGET_USD = 1000;

function isBudget(budgetUsd: number | null): boolean {
  return (
    budgetUsd === null ||
    (Number.isFinite(budgetUsd) &&
      budgetUsd >= 0 &&
      budgetUsd <= MAX_BUDGET_USD)
  );
}

export async function grantServerKey(
  userIds: string[],
  firstGrantBudgetUsd: number | null,
): Promise<void> {
  await requireAdmin();
  if (userIds.length === 0 || !isBudget(firstGrantBudgetUsd)) return;
  await grantServerKeyAccess(userIds, firstGrantBudgetUsd);
  revalidatePath("/admin/users");
}

export async function revokeServerKey(userId: string): Promise<void> {
  await requireAdmin();
  await revokeServerKeyAccess(userId);
  revalidatePath("/admin/users");
}

export async function setServerKeyBudget(
  userId: string,
  budgetUsd: number | null,
): Promise<void> {
  await requireAdmin();
  if (!isBudget(budgetUsd)) return;
  await prisma.user.update({
    where: { id: userId },
    data: { serverKeyBudgetUsd: budgetUsd },
  });
  revalidatePath("/admin/users");
}

// Record that an email went out, or (`sent: false`) take the record back after
// a compose window that was closed without sending.
export async function stampEmail(
  userId: string,
  email: "invite" | "followUp",
  sent: boolean,
): Promise<void> {
  await requireAdmin();
  const at = sent ? nowDate() : null;
  await prisma.user.update({
    where: { id: userId },
    data:
      email === "invite" ? { inviteEmailedAt: at } : { followUpEmailedAt: at },
  });
  revalidatePath("/admin/users");
}

export async function deleteUser(
  userId: string,
): Promise<DeleteUserAccountResult> {
  await requireAdmin();
  const result = await deleteUserAccount(userId);
  revalidatePath("/admin/users");
  return result;
}
