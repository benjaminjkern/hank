import { prisma } from "@/server/db/prisma";
import { nowMs } from "@/shared/utils/now";

import { costOf } from "./pricing";

// A cap on how much of the server's API key one account may spend.
//
// The cap is `User.serverKeyBudgetUsd` (null = none), and what's spent is every
// TokenUsage row billed to the server, priced by `costOf`. Two lines are drawn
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

type TokenSums = {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheCreationInputTokens: number | null;
  cacheReadInputTokens: number | null;
  webSearchRequests: number | null;
};

const TOKEN_SUMS = {
  inputTokens: true,
  outputTokens: true,
  cacheCreationInputTokens: true,
  cacheReadInputTokens: true,
  webSearchRequests: true,
} as const;

// `costOf` is linear in every token count, so pricing one model's summed tokens
// equals summing its rows' prices — which is what lets spend be one grouped
// query instead of a row per LLM call.
function costOfSums(model: string, sums: TokenSums): number {
  return costOf({
    model,
    inputTokens: sums.inputTokens ?? 0,
    outputTokens: sums.outputTokens ?? 0,
    cacheCreationInputTokens: sums.cacheCreationInputTokens ?? 0,
    cacheReadInputTokens: sums.cacheReadInputTokens ?? 0,
    webSearchRequests: sums.webSearchRequests ?? 0,
  });
}

async function readSpentUsd(userId: string): Promise<number> {
  const byModel = await prisma.tokenUsage.groupBy({
    by: ["model"],
    where: { userId, billedToServer: true },
    _sum: TOKEN_SUMS,
  });
  return byModel.reduce((usd, m) => usd + costOfSums(m.model, m._sum), 0);
}

/**
 * Server-key spend and last use for every account that has any, in one query —
 * the /admin/users columns.
 */
export async function loadServerKeySpendByUser(): Promise<
  Map<string, { spentUsd: number; lastUsedAt: Date }>
> {
  const rows = await prisma.tokenUsage.groupBy({
    by: ["userId", "model"],
    where: { billedToServer: true },
    _sum: TOKEN_SUMS,
    _max: { createdAt: true },
  });
  const byUser = new Map<string, { spentUsd: number; lastUsedAt: Date }>();
  for (const row of rows) {
    const usd = costOfSums(row.model, row._sum);
    // A group exists only because it has rows, so its max is never null.
    const usedAt = row._max.createdAt ?? new Date(0);
    const held = byUser.get(row.userId);
    if (!held) {
      byUser.set(row.userId, { spentUsd: usd, lastUsedAt: usedAt });
      continue;
    }
    held.spentUsd += usd;
    if (usedAt > held.lastUsedAt) held.lastUsedAt = usedAt;
  }
  return byUser;
}

// Spend held in memory for accounts that have a budget, so the ceiling can be
// checked before every LLM call without a query each time. Read from the table,
// kept current by `addServerKeySpend` as usage is recorded, and re-read once it
// is older than TALLY_MAX_AGE_MS so spend this process never saw (a script, a
// usage row that failed to write) can't skew it for long.
type Tally = { spentUsd: number; budgetUsd: number; readAt: number };
const tallies = new Map<string, Tally>();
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

const ceilingWatchers = new Map<string, Set<() => void>>();

/**
 * Call `onReached` the moment this account's spend reaches the ceiling. A chat
 * run watches for its own duration and stops itself — ending as a Stop does,
 * with what it already said saved, instead of failing call by call as each one
 * is refused the key. Returns the function that stops watching.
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
