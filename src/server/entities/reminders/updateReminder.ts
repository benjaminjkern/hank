import { prisma } from "@/server/db/prisma";
import { nowDate } from "@/shared/utils/now";

export type UpdateReminderPatch = {
  note?: string;
  dueAt?: Date;
  done?: true;
};

// Reword, move or finish one reminder. Moving it opens it again, so a finished
// one given a new date comes back on that date. Null when the user has no such
// reminder.
export async function updateReminder(args: {
  userId: string;
  reminderId: string;
  patch: UpdateReminderPatch;
}): Promise<{ note: string; dueAt: Date } | null> {
  const { note, dueAt, done } = args.patch;
  const [updated] = await prisma.reminder.updateManyAndReturn({
    where: { id: args.reminderId, userId: args.userId },
    data: {
      ...(note !== undefined ? { note } : {}),
      ...(dueAt ? { dueAt, doneAt: null } : {}),
      ...(done ? { doneAt: nowDate() } : {}),
    },
    select: { note: true, dueAt: true },
  });
  return updated ?? null;
}
