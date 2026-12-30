import { prisma } from "@/server/db/prisma";
import { processSingleton } from "@/server/platform/processSingleton";
import { nowMs } from "@/shared/utils/now";

// A cap on how much of the server's API key one account may spend.
//
// The cap is `User.serverKeyBudgetUsd` (null = none), and what's spent is the
// `costUsd` of every TokenUsage row billed to the server. Two lines are drawn
// from that one number:
//
//   the budget  — no NEW message starts once it is spent. runUserMessage asks
//                 `isServerKeyBudgetSpent` before it opens a run.
//   the ceiling — the budget plus RUN_OVERSHOOT_USD. Work already under way
//                 may finish past the budget rather than be cut off
//                 mid-thought, but not past this: the key resolvers refuse the
//                 server key, and a run that is watching is stopped.
//
// So a message is never refused halfway for crossing the budget, and no path —
// chat or otherwise — can spend past the ceiling.

/** What a first grant caps an account at, unless the admin says otherwise. */
export const TRIAL_BUDGET_USD = 2;

/** How far past its budget an account's in-flight work may run. */
export const RUN_OVERSHOOT_USD = 1;

export class ServerKeyBudgetSpentError extends Error {
  readonly code = "SERVER_KEY_BUDGET_SPENT" as const;
  constructor() {
    super("This account has used up its share of the server's API key");
    this.name = "ServerKeyBudgetSpentError";
  }
}

export type ServerKeyBudget =
  { budgetUsd: null } | { budgetUsd: number; spentUsd: number };

export function isServerKeyBudgetSpent(budget: ServerKeyBudget): boolean {
  return budget.budgetUsd !== null && budget.spentUsd >= budget.budgetUsd;
}

async function readSpentUsd(userId: string): Promise<number> {
  const spent = await prisma.tokenUsage.aggregate({
    where: { userId, billedToServer: true },
    _sum: { costUsd: true },
  });
  return spent._sum.costUsd ?? 0;
}

/**
 * Server-key spend and last use for every account that has any, in one query —
 * the /admin/users columns.
 */
export async function loadServerKeySpendByUser(): Promise<
  Map<string, { spentUsd: number; lastUsedAt: Date }>
> {
  const rows = await prisma.tokenUsage.groupBy({
    by: ["userId"],
    where: { billedToServer: true },
    _sum: { costUsd: true },
    _max: { createdAt: true },
  });
  return new Map(
    rows.map((row) => [
      row.userId,
      {
        spentUsd: row._sum.costUsd ?? 0,
        // A group exists only because it has rows, so its max is never null.
        lastUsedAt: row._max.createdAt ?? new Date(0),
      },
    ]),
  );
}

// Spend held in memory for accounts that have a budget, so the ceiling can be
// checked before every LLM call without a query each time. Read from the table,
// kept current by `addServerKeySpend` as usage is recorded, and re-read once it
// is older than TALLY_MAX_AGE_MS so spend this process never saw (a script, a
// usage row that failed to write) can't skew it for long.
type Tally = { spentUsd: number; budgetUsd: number; readAt: number };
const tallies = processSingleton(
  "serverKeyTallies",
  () => new Map<string, Tally>(),
);
const TALLY_MAX_AGE_MS = 60_000;

async function spentUsdFor(userId: string, budgetUsd: number): Promise<number> {
  const held = tallies.get(userId);
  if (held && nowMs() - held.readAt < TALLY_MAX_AGE_MS) {
    // The budget is re-read from the row by every caller, so an admin's change
    // takes effect on the account's next call.
    held.budgetUsd = budgetUsd;
    return held.spentUsd;
  }
  const spentUsd = await readSpentUsd(userId);
  tallies.set(userId, { spentUsd, budgetUsd, readAt: nowMs() });
  return spentUsd;
}

/**
 * The account's budget and what it has spent against it. `budgetUsd: null`
 * means nothing caps it — no budget is set, or it has its own DeepSeek key, in
 * which case a message it sends isn't spending ours.
 */
export async function loadServerKeyBudget(
  userId: string,
): Promise<ServerKeyBudget> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { serverKeyBudgetUsd: true, deepseekKeyEncrypted: true },
  });
  const budgetUsd = user?.deepseekKeyEncrypted
    ? null
    : (user?.serverKeyBudgetUsd ?? null);
  if (budgetUsd === null) return { budgetUsd: null };
  return { budgetUsd, spentUsd: await spentUsdFor(userId, budgetUsd) };
}

/**
 * Throws once the account's spend has reached the ceiling. The key resolvers
 * call it on their way to handing out the server key, passing the budget off
 * the user row they already read.
 */
export async function assertUnderServerKeyCeiling(
  userId: string,
  budgetUsd: number | null,
): Promise<void> {
  if (budgetUsd === null) {
    tallies.delete(userId);
    return;
  }
  const spentUsd = await spentUsdFor(userId, budgetUsd);
  if (spentUsd >= budgetUsd + RUN_OVERSHOOT_USD) {
    throw new ServerKeyBudgetSpentError();
  }
}

const ceilingWatchers = processSingleton(
  "serverKeyCeilingWatchers",
  () => new Map<string, Set<() => void>>(),
);

/**
 * Call `onReached` the moment this account's spend reaches the ceiling. A chat
 * run or a background one watches for its own duration and stops itself —
 * ending as a Stop does, with what it already did saved, instead of failing call
 * by call as each one is refused the key. Returns the function that stops
 * watching.
 */
export function watchServerKeyCeiling(
  userId: string,
  onReached: () => void,
): () => void {
  const watchers = ceilingWatchers.get(userId) ?? new Set();
  ceilingWatchers.set(userId, watchers);
  watchers.add(onReached);
  return () => {
    watchers.delete(onReached);
    if (watchers.size === 0) ceilingWatchers.delete(userId);
  };
}

/** Count `usd` of server-key spend the moment it happens. `recordUsage` only. */
export function addServerKeySpend(userId: string, usd: number): void {
  const tally = tallies.get(userId);
  if (!tally) return;
  tally.spentUsd += usd;
  if (tally.spentUsd < tally.budgetUsd + RUN_OVERSHOOT_USD) return;
  for (const onReached of ceilingWatchers.get(userId) ?? []) onReached();
}
