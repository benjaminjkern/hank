import { prisma } from "@/server/db/prisma";
import type { FeedbackSource } from "@/server/generated/prisma/client";
import { notifyAdmin } from "@/server/platform/notifications/pushAdmin";
import { nowMs } from "@/shared/utils/now";

// What a user tells the operator, in their own words. Read at /admin/feedback.

const MAX_BODY_CHARS = 5000;

// A person has a few things to say in a day, not dozens — and every one of
// these is a push notification on the admin's phone.
const MAX_PER_DAY = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

export type SubmitFeedbackResult = { ok: true } | { ok: false; error: string };

export async function submitFeedback(
  userId: string,
  feedback: { body: string; source: FeedbackSource },
): Promise<SubmitFeedbackResult> {
  const body = feedback.body.trim();
  if (!body) return { ok: false, error: "Write something first." };
  if (body.length > MAX_BODY_CHARS) {
    return {
      ok: false,
      error: `That's over the ${MAX_BODY_CHARS.toLocaleString()}-character limit — trim it a little.`,
    };
  }

  const [user, sentToday] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { name: true, email: true },
    }),
    prisma.feedback.count({
      where: { userId, createdAt: { gt: new Date(nowMs() - DAY_MS) } },
    }),
  ]);
  if (!user) return { ok: false, error: "User not found." };
  if (sentToday >= MAX_PER_DAY) {
    return {
      ok: false,
      error: "That's a lot of feedback for one day — send the rest tomorrow.",
    };
  }

  await prisma.feedback.create({
    data: { userId, body, source: feedback.source },
  });

  // Who, not what: the text stays in the database, off the push service.
  void notifyAdmin(
    "Hank feedback",
    `${user.name ?? user.email ?? "Someone"} sent feedback`,
  );

  return { ok: true };
}
