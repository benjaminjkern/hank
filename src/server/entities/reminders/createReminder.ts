import { prisma } from "@/server/db/prisma";

// What a reminder is about. One thing at most, which is why this is a union and
// not three optional ids.
export type ReminderAbout =
  | { companyId: string }
  | { jobInteractionId: string }
  | { opportunityId: string };

export async function createReminder(args: {
  userId: string;
  note: string;
  dueAt: Date;
  about: ReminderAbout | null;
}): Promise<{ id: string }> {
  return await prisma.reminder.create({
    data: {
      userId: args.userId,
      note: args.note,
      dueAt: args.dueAt,
      ...args.about,
    },
    select: { id: true },
  });
}
