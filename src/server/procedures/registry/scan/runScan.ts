// The SCAN procedure's fan-out: for every unjudged NEW role on one board — a
// company's, or the job search's (BoardScope) — run scanOneJob (enrich then
// per-user match) and fold the outcomes. scanPoolWhere excludes the roles an
// earlier pass already stanced.
//
// Fan-out discipline:
//   - Concurrency capped so we don't slam the rate limit.
//   - On a 429/529 wall we ABORT the in-flight batch (chained AbortController)
//     and return `rateLimited`. We do NOT retry into the wall — the SDK already
//     backed off. Resumption is free: enrichment is cached on the Job and the
//     match pass only touches unstanced NEW rows, so the next pass finishes the
//     leftovers.
//   - Approaching the run's `deadlineAt`, workers stop claiming new jobs, what's
//     still in flight near the end is cut off, and we return `timedOut` — same
//     resumable shape as the rate-limit wall, so a board too big for one run is
//     read over several.
//   - A per-job error (not a rate limit) is non-fatal: we leave that job NEW and
//     a final sweep bumps it to SCANNED so the shortlist (which falls back to
//     rawContent) still sees it — no job gets stranded in NEW limbo.

import { statusEvent, type StatusSay } from "@/server/contracts";
import { prisma } from "@/server/db/prisma";
import { boardScopeWhere } from "@/server/entities/jobs/shortlistPool";
import { JobInteractionStatus } from "@/server/generated/prisma/client";
import { timeLeftMs } from "@/server/platform/agent/timeLeft";
import type { RunContext } from "@/server/platform/runContext";
import { procedure } from "@/server/procedures/lib/procedure";
import type { BoardScope } from "@/shared/shortlistBoardScope";
import { isUserAbortError } from "@/shared/utils/abort";
import { nowMs } from "@/shared/utils/now";

import { loadScanContext } from "./loadContext";
import { scanPoolWhere } from "./pool";
import { scanOneJob, type ScanJobOutcome } from "./scanOneJob";

// Max jobs scanned concurrently. Each worker does its job's enrich→match as two
// sequential calls, so this is also the ceiling on in-flight LLM requests. 16
// means a typical survivor pool (≤~20) clears in roughly one wave; it's a
// ceiling, not a target. We keep a cap rather than going unbounded so a
// 200-survivor board can't fire 200 concurrent calls into a rate limit.
const CONCURRENCY = 16;

export type RunScanResult = {
  ok: true;
  total: number; // pool size at start (scanPoolWhere)
  matched: number; // → SCANNED with a bucket
  skipped: number; // → proposed PASS stance (the commit closes it)
  enriched: number; // enrich cache misses (newly computed)
  cached: number; // enrich cache hits
  errors: number; // non-fatal per-job failures
  rateLimited: boolean; // hit a 429/529 wall; remainder left NEW for next pass
  timedOut: boolean; // ran out of run budget; remainder left NEW for next pass
};

type ScanArgs = RunContext & {
  scope: BoardScope;
  sessionId: string;
  dryRun?: boolean;
  // Read at most this many roles, oldest first; the rest stay in the pool for
  // the next pass. A job search caps what one run spends on full reads.
  limit?: number;
  // Where a long scan says how far it's got. The caller says how it starts and
  // ends; omitted where nobody is watching.
  say?: StatusSay;
};

export const runScan = procedure(
  "scan",
  async (args: ScanArgs): Promise<RunScanResult> => await scan(args),
  {
    summarize: (r) =>
      `${r.matched} matched, ${r.skipped} skipped, ${r.errors} error${r.errors === 1 ? "" : "s"}${r.rateLimited ? " (rate-limited)" : ""}${r.timedOut ? " (out of run budget)" : ""}`,
  },
);

// No job is started with less of the run left than this: enough for a worker's
// two calls, enrich then match, to land.
const LAST_START_MS = 60_000;
// And what's still in flight with this much left is cut off, so one slow call
// can't take the whole run past its deadline. A job cut off stays unread, for
// the next pass.
const CUTOFF_MS = 30_000;

// How often a long scan says how far it's got.
const PROGRESS_EVERY_MS = 60_000;

async function scan(args: ScanArgs): Promise<RunScanResult> {
  const pool = await prisma.jobInteraction.findMany({
    where: {
      userId: args.userId,
      ...boardScopeWhere(args.scope),
      ...scanPoolWhere(),
    },
    orderBy: { createdAt: "asc" },
    ...(args.limit !== undefined ? { take: args.limit } : {}),
    select: { jobId: true, job: { select: { companyId: true } } },
  });
  const jobIds = pool.map((s) => s.jobId);

  const result: RunScanResult = {
    ok: true,
    total: jobIds.length,
    matched: 0,
    skipped: 0,
    enriched: 0,
    cached: 0,
    errors: 0,
    rateLimited: false,
    timedOut: false,
  };
  if (jobIds.length === 0) return result;

  const context = await loadScanContext(
    args.userId,
    pool.flatMap((p) => (p.job.companyId ? [p.job.companyId] : [])),
  );

  // Internal controller chained to the caller's Stop signal so a rate-limit wall
  // (or a user Stop) tears down in-flight sub-agent calls promptly.
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (args.signal) {
    if (args.signal.aborted) controller.abort();
    else args.signal.addEventListener("abort", onAbort, { once: true });
  }
  const cutoffTimer =
    args.deadlineAt === undefined
      ? undefined
      : setTimeout(
          () => {
            result.timedOut = true;
            controller.abort();
          },
          Math.max(0, timeLeftMs(args) - CUTOFF_MS),
        );

  let lastProgressAt = nowMs();
  const sayProgress = async () => {
    const read = result.matched + result.skipped + result.errors;
    if (read === jobIds.length) return;
    if (nowMs() - lastProgressAt < PROGRESS_EVERY_MS) return;
    // Before the await, so the workers finishing meanwhile don't report too.
    lastProgressAt = nowMs();
    await args.say?.(
      statusEvent(
        `Read ${read} of ${jobIds.length} so far — ${result.matched} ${result.matched === 1 ? "looks" : "look"} like a fit…`,
      ),
    );
  };

  let cursor = 0;
  const worker = async (): Promise<void> => {
    // `cursor++` is read-then-incremented with no await between, so it's a safe
    // atomic claim under the single-threaded event loop.
    while (!controller.signal.aborted) {
      // Out of run budget → stop claiming; in-flight siblings have until the
      // cutoff to finish and land.
      if (cursor >= jobIds.length) return;
      if (timeLeftMs(args) < LAST_START_MS) {
        result.timedOut = true;
        return;
      }
      const idx = cursor++;

      let outcome: ScanJobOutcome;
      try {
        // eslint-disable-next-line no-await-in-loop -- this await IS the concurrency limit: N workers draining a shared cursor is how the pool stays bounded
        outcome = await scanOneJob({
          jobId: jobIds[idx],
          userId: args.userId,
          sessionId: args.sessionId,
          context,
          trace: args.trace,
          signal: controller.signal,
          dryRun: args.dryRun,
        });
      } catch (err) {
        // Usually OUR OWN abort — a sibling worker hit a rate-limit wall, or the
        // run's time ran out — and the partial result still has to come back
        // saying which, so this worker just stands down.
        if (isUserAbortError(err)) return;
        throw err;
      }

      if (outcome.kind === "rate_limited") {
        result.rateLimited = true;
        controller.abort();
        return;
      }
      if (outcome.kind === "error") {
        result.errors++;
        continue; // leave NEW; final sweep bumps it to SCANNED
      }
      if (outcome.enrichment === "enriched") result.enriched++;
      else if (outcome.enrichment === "cached") result.cached++;

      if (outcome.kind === "matched") result.matched++;
      else if (outcome.kind === "skipped") result.skipped++;
      // kind === "not_enriched": no body to judge — leave NEW; the final sweep
      // promotes it to SCANNED so the shortlist sees it from metadata.
      // eslint-disable-next-line no-await-in-loop -- said between this worker's jobs; the others carry on
      await sayProgress();
    }
  };

  try {
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, jobIds.length) }, () =>
        worker(),
      ),
    );
  } finally {
    clearTimeout(cutoffTimer);
    args.signal?.removeEventListener("abort", onAbort);
  }
  // A Stop ends the caller too: a count of what got read before it would be
  // narrated as the whole board. What landed is saved, and the next pass picks
  // up from there.
  args.signal?.throwIfAborted();

  // No company-feed event here: a skip is a PROPOSED pass, not a close — the
  // commit is what closes rows, and its SHORTLIST_RAN event carries the real
  // outcome. Writing "Closed N roles" at scan time put a decision in the feed
  // that nothing had made yet.
  if (!args.dryRun) {
    // Final sweep: ONLY when the pool was actually drained — promote any job
    // still in it (errored, or no body to match on) to SCANNED so the shortlist
    // rollup considers it instead of leaving it stranded. Eventless bump. A
    // partial exit (rate-limit wall, run budget) must NOT sweep: the
    // leftovers were never read, and SCANNED would tell the shortlist they were.
    // Only the jobs this pass claimed: a capped pass leaves the rest of the
    // pool unread, and they must stay readable.
    const drained = !result.rateLimited && !result.timedOut;
    if (drained) {
      await prisma.jobInteraction.updateMany({
        where: {
          userId: args.userId,
          jobId: { in: jobIds },
          ...scanPoolWhere(),
        },
        data: { status: JobInteractionStatus.SCANNED },
      });
    }
  }

  return result;
}
