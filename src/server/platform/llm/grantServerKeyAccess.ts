import { prisma } from "@/server/db/prisma";
import { nowDate } from "@/shared/utils/now";

// Letting accounts onto the server's API key, and taking them off it. The
// admin's answer to requestServerKeyAccess.ts.

/**
 * Grant the server key to every account in `userIds` that doesn't have it.
 *
 * An account's FIRST grant also sets its budget to `firstGrantBudgetUsd` (null
 * = no cap). A re-grant leaves the budget alone: by then an admin has had the
 * chance to choose one, and overwriting it would undo that choice — or cap an
 * account that already spent past the new figure.
 */
export async function grantServerKeyAccess(
  userIds: string[],
  firstGrantBudgetUsd: number | null,
): Promise<void> {
  const serverKeyGrantedAt = nowDate();
  // In this order: the second statement would otherwise stamp the first-time
  // accounts as granted before the first could give them their budget.
  await prisma.$transaction([
    prisma.user.updateMany({
      where: {
        id: { in: userIds },
        canUseServerKey: false,
        serverKeyGrantedAt: null,
      },
      data: {
        canUseServerKey: true,
        serverKeyGrantedAt,
        serverKeyBudgetUsd: firstGrantBudgetUsd,
      },
    }),
    prisma.user.updateMany({
      where: { id: { in: userIds }, canUseServerKey: false },
      data: { canUseServerKey: true, serverKeyGrantedAt },
    }),
  ]);
}

/** Take the server key away. The budget and the grant time stay on the row. */
export async function revokeServerKeyAccess(userId: string): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: { canUseServerKey: false },
  });
}
