// Who is owed a follow-up email, and which one. Only an account that was sent
// an invite from this page can be owed one, and each gets one, ever.

export type FollowUpKind =
  | "never_used" // invited, and hasn't used Hank since
  | "went_quiet"; // used it, then stopped

const HOUR_MS = 60 * 60 * 1000;
// People read email late, so "hasn't tried it" waits longer than "stopped".
const NEVER_USED_AFTER_MS = 48 * HOUR_MS;
const WENT_QUIET_AFTER_MS = 24 * HOUR_MS;

export function followUpDue(
  account: {
    inviteEmailedAt: Date | null;
    followUpEmailedAt: Date | null;
    lastUsedAt: Date | null;
    feedbackCount: number;
    budgetSpent: boolean;
  },
  nowMs: number,
): FollowUpKind | null {
  if (!account.inviteEmailedAt || account.followUpEmailedAt) return null;
  // They've already said what they think, or the trial-end notice is asking.
  if (account.feedbackCount > 0 || account.budgetSpent) return null;

  const invitedMs = account.inviteEmailedAt.getTime();
  const lastUsedMs = account.lastUsedAt?.getTime() ?? null;
  if (lastUsedMs === null || lastUsedMs <= invitedMs) {
    return nowMs - invitedMs >= NEVER_USED_AFTER_MS ? "never_used" : null;
  }
  return nowMs - lastUsedMs >= WENT_QUIET_AFTER_MS ? "went_quiet" : null;
}
