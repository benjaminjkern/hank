// Work that outlives the chat message that started it. One BackgroundRun row
// each: what it is, what it's doing, and the note it leaves when it ends.
//
// The rule: BACKGROUND WORK NEVER TAKES THE FLOOR. A run saves its results
// where they belong and leaves one note. It doesn't move the panel, put up a
// widget, start another step or make anyone speak, and its row holds no "next".
//
// This file knows how a run lives and dies, not what any of them does. Each kind
// supplies a body and what to say when the body doesn't finish; the note is
// opaque content blocks, and writing it into the chat is the caller's
// `deliverNotes`.
//
// A run is owned by whichever process holds its LEASE: a deadline in the row,
// pushed forward while the process is alive. A process that dies stops pushing
// it, and `resumeLapsedBackgroundRuns`, called on a schedule, hands the run to
// a live one. A lease rather than a sweep at startup because a deploy has the
// old server and the new one up together, and the new one must not take over
// work the old one is still doing. `runId` names the current attempt, so every
// write is conditional on it: a process that lost its run can't write over the
// one that took it.

import { prisma } from "@/server/db/prisma";
import {
  BackgroundRunStatus,
  Prisma,
  type BackgroundRun,
} from "@/server/generated/prisma/client";
import { processSingleton } from "@/server/platform/processSingleton";
import type { RunContext } from "@/server/platform/runContext";
import { nowDate, nowMs } from "@/shared/utils/now";

import { withCaptureContext } from "./captureContext";
import { newRunTreeId } from "./ids";
import { openRunTrace } from "./runTrace";
import {
  isServerKeyBudgetSpent,
  loadServerKeyBudget,
  ServerKeyBudgetSpentError,
  watchServerKeyCeiling,
} from "./serverKeyBudget";

// One content block of a note, stored and written as it stands.
export type NoteBlock = { type: string } & Record<string, unknown>;

// Why a run ended without finishing. `detail` is operator text.
export type BackgroundRunEnd =
  | { why: "stopped" }
  | { why: "out_of_usage" }
  | { why: "failed"; detail: string };

export type BackgroundRunContext = RunContext & {
  sessionId: string;
  // One line on what it's doing now, shown while it runs.
  setProgress: (line: string) => Promise<void>;
  // What to leave in the chat if it finishes. The last call wins.
  setNote: (blocks: NoteBlock[]) => void;
};

export type BackgroundKind<TInput extends Prisma.InputJsonValue> = {
  // Starts the work, and restarts it from wherever the database says it got to:
  // a run picked up by another process enters here again with the same input.
  run: (input: TInput, ctx: BackgroundRunContext) => Promise<void>;
  // The note for a run that didn't finish.
  describeEnd: (end: BackgroundRunEnd) => NoteBlock[];
};

type Timing = {
  leaseMs: number;
  heartbeatMs: number;
  limitMs: number;
  unwindMs: number;
};

const TIMING: Timing = {
  // Three missed heartbeats hand the run over.
  leaseMs: 60_000,
  heartbeatMs: 20_000,
  // The most one attempt may take.
  limitMs: 10 * 60_000,
  // How long a body that was told to stop gets to come back before the run ends
  // without it.
  unwindMs: 15_000,
};

// A run that keeps dying with its process is a run that kills it.
const MAX_ATTEMPTS = 3;
// A lease this far gone belongs to a server that has no schedule to pick it up
// (`next dev`). The run counts as over: it must not hold its kind forever.
const ABANDONED_AFTER_MS = 5 * 60_000;
// How long a stop waits for the body to come back, so what follows it (a new
// run of the same kind) doesn't start beside the old one.
const STOP_WAIT_MS = 5_000;
// Per tick. More than this lapse only when a whole server died; the next tick
// takes the rest.
const RESUMES_PER_TICK = 5;

// Runs this process is executing.
const liveRuns = processSingleton(
  "backgroundRuns",
  () => new Map<string, { abandon: () => void; ended: Promise<void> }>(),
);

function runningWhere(): Prisma.BackgroundRunWhereInput {
  return {
    status: BackgroundRunStatus.RUNNING,
    leaseUntil: { gt: new Date(nowMs() - ABANDONED_AFTER_MS) },
  };
}

const RUNNING_SELECT = {
  id: true,
  kind: true,
  label: true,
  progress: true,
  startedAt: true,
} satisfies Prisma.BackgroundRunSelect;

export type RunningBackgroundRun = Pick<
  BackgroundRun,
  keyof typeof RUNNING_SELECT
>;

export async function listRunningBackgroundRuns(
  userId: string,
): Promise<RunningBackgroundRun[]> {
  return await prisma.backgroundRun.findMany({
    where: { userId, ...runningWhere() },
    orderBy: { startedAt: "asc" },
    select: RUNNING_SELECT,
  });
}

// Those, and the ones that finished but whose note isn't in the chat yet: what a
// user is still waiting to hear from. A run they stopped isn't one. A single
// query, because a run finishing between two would be in neither.
export async function listAwaitedBackgroundRuns(
  userId: string,
): Promise<RunningBackgroundRun[]> {
  return await prisma.backgroundRun.findMany({
    where: {
      userId,
      OR: [
        runningWhere(),
        {
          status: {
            in: [BackgroundRunStatus.DONE, BackgroundRunStatus.FAILED],
          },
          note: { not: Prisma.DbNull },
          notedAt: null,
        },
      ],
    },
    orderBy: { startedAt: "asc" },
    select: RUNNING_SELECT,
  });
}

export async function userHasBackgroundRun(userId: string): Promise<boolean> {
  const running = await prisma.backgroundRun.findFirst({
    where: { userId, ...runningWhere() },
    select: { id: true },
  });
  return running !== null;
}

type Attempt = Pick<
  BackgroundRun,
  "id" | "userId" | "sessionId" | "kind" | "input" | "runId"
> & { timeZone?: string };

export function createBackgroundRuns<
  TInputs extends Record<string, Prisma.InputJsonValue>,
>(args: {
  kinds: { [K in keyof TInputs]: BackgroundKind<TInputs[K]> };
  // Write whatever notes this chat is owed, unless something holds it.
  deliverNotes: (sessionId: string) => Promise<unknown>;
  // Shorter clocks, for the regression script.
  timing?: Partial<Timing>;
}) {
  const { deliverNotes } = args;
  const timing = { ...TIMING, ...args.timing };
  // Looked up by a stored string, so a kind that's gone reads as undefined.
  const kinds = args.kinds as unknown as Record<
    string,
    BackgroundKind<Prisma.InputJsonValue> | undefined
  >;

  // Start one, unless this user already has one of its kind going. Resolves once
  // the row exists; the work itself is not awaited.
  async function startBackgroundRun<K extends keyof TInputs & string>(req: {
    userId: string;
    sessionId: string;
    timeZone?: string;
    kind: K;
    input: TInputs[K];
    label: string;
  }): Promise<
    { ok: true; id: string } | { ok: false; running: RunningBackgroundRun }
  > {
    const runningKey = `${req.userId}:${req.kind}`;
    for (;;) {
      const runId = newRunTreeId();
      // The unique key decides a race; `skipDuplicates` makes losing it a
      // result rather than an error.
      // eslint-disable-next-line no-await-in-loop -- tried again only once the run that held the key is gone
      const [created] = await prisma.backgroundRun.createManyAndReturn({
        data: [
          {
            userId: req.userId,
            sessionId: req.sessionId,
            kind: req.kind,
            input: req.input,
            label: req.label,
            runningKey,
            leaseUntil: leaseFromNow(),
            runId,
          },
        ],
        skipDuplicates: true,
      });
      if (created) {
        void execute({ ...created, timeZone: req.timeZone });
        return { ok: true, id: created.id };
      }
      // eslint-disable-next-line no-await-in-loop -- as above
      const running = await prisma.backgroundRun.findUnique({
        where: { runningKey },
        select: { ...RUNNING_SELECT, leaseUntil: true },
      });
      // Ended between the two statements: the key is free now.
      if (!running) continue;
      if (nowMs() - running.leaseUntil.getTime() < ABANDONED_AFTER_MS) {
        return { ok: false, running };
      }
      // eslint-disable-next-line no-await-in-loop -- as above
      await prisma.backgroundRun.updateMany({
        where: { runningKey, leaseUntil: running.leaseUntil },
        data: {
          status: BackgroundRunStatus.FAILED,
          runningKey: null,
          finishedAt: nowDate(),
        },
      });
    }
  }

  // End a run on the user's say-so. The row is settled first, so it's over even
  // if another process is the one executing it: that one finds out at its next
  // heartbeat. Null when it had already ended.
  async function stopBackgroundRun(
    userId: string,
    id: string,
    // What to leave in the chat, when the stop is reported some other way than
    // the kind's own note.
    note?: NoteBlock[],
  ): Promise<{ label: string } | null> {
    const run = await prisma.backgroundRun.findFirst({
      where: { id, userId, status: BackgroundRunStatus.RUNNING },
      select: { kind: true, label: true, sessionId: true },
    });
    if (!run) return null;
    const { count } = await prisma.backgroundRun.updateMany({
      where: { id, status: BackgroundRunStatus.RUNNING },
      data: ending(
        BackgroundRunStatus.STOPPED,
        note ?? kinds[run.kind]?.describeEnd({ why: "stopped" }) ?? null,
      ),
    });
    if (count === 0) return null;
    const live = liveRuns.get(id);
    if (live) {
      live.abandon();
      await Promise.race([live.ended, sleep(STOP_WAIT_MS)]);
    }
    await tryDeliverNotes(run.sessionId);
    return { label: run.label };
  }

  // Take over the runs whose process went away, and write any note a run left
  // while its chat was busy and nothing has written since. Called on a schedule.
  async function resumeLapsedBackgroundRuns(): Promise<void> {
    const lapsed = await prisma.backgroundRun.findMany({
      where: {
        status: BackgroundRunStatus.RUNNING,
        leaseUntil: { lt: nowDate() },
      },
      orderBy: { leaseUntil: "asc" },
      take: RESUMES_PER_TICK,
    });
    await Promise.all(lapsed.map(resume));

    const owed = await prisma.backgroundRun.findMany({
      where: {
        status: { not: BackgroundRunStatus.RUNNING },
        notedAt: null,
        note: { not: Prisma.DbNull },
      },
      distinct: ["sessionId"],
      select: { sessionId: true },
      take: RESUMES_PER_TICK,
    });
    await Promise.all(owed.map((r) => tryDeliverNotes(r.sessionId)));
  }

  async function resume(lapsed: BackgroundRun): Promise<void> {
    const runId = newRunTreeId();
    // Conditional on the attempt that was read, so of two servers sweeping at
    // once exactly one takes it.
    const { count } = await prisma.backgroundRun.updateMany({
      where: {
        id: lapsed.id,
        runId: lapsed.runId,
        status: BackgroundRunStatus.RUNNING,
        leaseUntil: { lt: nowDate() },
      },
      data: { runId, leaseUntil: leaseFromNow(), attempt: { increment: 1 } },
    });
    if (count === 0) return;
    const attempt = { ...lapsed, runId };
    if (lapsed.attempt >= MAX_ATTEMPTS) {
      await finish(attempt, {
        why: "failed",
        detail: `the server went away during each of its ${MAX_ATTEMPTS} attempts`,
      });
      return;
    }
    // A run this process took over is new work on the server's key.
    if (isServerKeyBudgetSpent(await loadServerKeyBudget(lapsed.userId))) {
      await finish(attempt, { why: "out_of_usage" });
      return;
    }
    void execute(attempt);
  }

  // Run one attempt to its end. Never rejects: nobody is awaiting it.
  function execute(run: Attempt): Promise<void> {
    const controller = new AbortController();
    // Set when this process is told to let go of the run. Whoever told it has
    // written the row, or is about to.
    let abandoned = false;
    let end: BackgroundRunEnd | null = null;
    const cutOff = (why: BackgroundRunEnd) => {
      end ??= why;
      controller.abort();
    };
    const abandon = () => {
      abandoned = true;
      controller.abort();
    };

    const attempt = async () => {
      let note: NoteBlock[] | null = null;
      let returned = false;
      const mine = {
        id: run.id,
        runId: run.runId,
        status: BackgroundRunStatus.RUNNING,
      };
      const stopWatchingCeiling = watchServerKeyCeiling(run.userId, () =>
        cutOff({ why: "out_of_usage" }),
      );
      const limit = setTimeout(
        () =>
          cutOff({
            why: "failed",
            detail: `ran past its ${Math.round(timing.limitMs / 60_000)}-minute limit`,
          }),
        timing.limitMs,
      );
      let heldUntil = nowMs() + timing.leaseMs;
      const heartbeat = setInterval(() => {
        const leaseUntil = leaseFromNow();
        prisma.backgroundRun
          .updateMany({ where: mine, data: { leaseUntil } })
          .then(({ count }) => {
            if (count === 0) abandon();
            else heldUntil = leaseUntil.getTime();
          })
          .catch(() => {
            // Out of touch for longer than the lease: someone else may have it.
            if (nowMs() > heldUntil) abandon();
          });
      }, timing.heartbeatMs);
      const runTrace = openRunTrace(run);

      try {
        const kind = kinds[run.kind];
        if (!kind) throw new Error(`nothing runs a "${run.kind}"`);
        // Its own run in every respect: nothing here comes from the chat run
        // that started it, and nothing here counts as that run getting
        // anywhere. Each is cleared by name because a nested context merges over
        // the one it was opened in.
        const body = withCaptureContext(
          {
            runId: run.runId,
            messageId: undefined,
            parentToolUseId: undefined,
            signOfLife: undefined,
          },
          () =>
            kind.run(run.input as Prisma.InputJsonValue, {
              userId: run.userId,
              sessionId: run.sessionId,
              timeZone: run.timeZone,
              runId: run.runId,
              trace: runTrace.trace,
              signal: controller.signal,
              deadlineAt: nowMs() + timing.limitMs,
              setNote: (blocks) => {
                note = blocks;
              },
              setProgress: async (progress) => {
                await prisma.backgroundRun
                  .updateMany({ where: mine, data: { progress } })
                  .catch((err: unknown) => {
                    console.warn("[background run] progress not saved:", err);
                  });
              },
            }),
        );
        await Promise.race([
          body,
          rejectAfterAbort(controller.signal, timing.unwindMs),
        ]);
        returned = true;
      } catch (err) {
        end ??=
          err instanceof ServerKeyBudgetSpentError
            ? { why: "out_of_usage" }
            : {
                why: "failed",
                detail: err instanceof Error ? err.message : String(err),
              };
      } finally {
        stopWatchingCeiling();
        clearTimeout(limit);
        clearInterval(heartbeat);
        await runTrace.save();
      }
      if (abandoned) return;
      // A body cut off on its last step may still have finished: what it has to
      // show for it is its note.
      await finish(run, returned && note !== null ? null : end, note);
    };

    const ended = attempt()
      .catch((err: unknown) => {
        // The row still says RUNNING, so once its lease runs out another
        // attempt picks it up.
        console.error(`[background run] ${run.kind} ${run.id}:`, err);
      })
      .finally(() => {
        // Another attempt of the same run may have started here since.
        if (liveRuns.get(run.id)?.abandon === abandon) liveRuns.delete(run.id);
      });
    liveRuns.set(run.id, { abandon, ended });
    return ended;
  }

  // Settle the row, if this attempt still owns it, and leave the note.
  async function finish(
    run: Pick<BackgroundRun, "id" | "kind" | "runId">,
    end: BackgroundRunEnd | null,
    note: NoteBlock[] | null = null,
  ): Promise<void> {
    const [settled] = await prisma.backgroundRun.updateManyAndReturn({
      where: {
        id: run.id,
        runId: run.runId,
        status: BackgroundRunStatus.RUNNING,
      },
      data: ending(
        end === null
          ? BackgroundRunStatus.DONE
          : end.why === "failed"
            ? BackgroundRunStatus.FAILED
            : BackgroundRunStatus.STOPPED,
        end === null ? note : (kinds[run.kind]?.describeEnd(end) ?? null),
      ),
      select: { sessionId: true },
    });
    if (settled) await tryDeliverNotes(settled.sessionId);
  }

  // Best-effort: a note nothing wrote here is written by the next message in
  // that chat, or by the schedule.
  async function tryDeliverNotes(sessionId: string): Promise<void> {
    try {
      await deliverNotes(sessionId);
    } catch (err) {
      console.warn("[background run] note not delivered:", err);
    }
  }

  function leaseFromNow(): Date {
    return new Date(nowMs() + timing.leaseMs);
  }

  return { startBackgroundRun, stopBackgroundRun, resumeLapsedBackgroundRuns };
}

function ending(status: BackgroundRunStatus, note: NoteBlock[] | null) {
  return {
    status,
    runningKey: null,
    finishedAt: nowDate(),
    ...(note ? { note: note as Prisma.InputJsonValue } : {}),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Rejects once `signal` has been aborted for `ms`: the way out of a body that
// never notices it was told to stop.
function rejectAfterAbort(signal: AbortSignal, ms: number): Promise<never> {
  return new Promise((_resolve, reject) => {
    const giveUp = () => {
      setTimeout(() => reject(new Error("it was told to stop and didn't")), ms);
    };
    if (signal.aborted) giveUp();
    else signal.addEventListener("abort", giveUp, { once: true });
  });
}
