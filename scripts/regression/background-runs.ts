// Regression for background runs (src/server/platform/runs/backgroundRun.ts) and
// the notes they leave in a chat: who gets to run, who takes over when a process
// dies, and that a note never lands inside a chat run. Fake bodies on shortened
// clocks, against a real Postgres, because every rule here is a race the
// database settles. No LLM: the keys are removed and any network call fails.
//
// WRITES to the database it's pointed at, so it refuses any host but this
// machine. It deliberately doesn't load .env, which names the production one.
// Give it an empty local database with the schema pushed:
//
//   export DATABASE_URL=postgresql://postgres@localhost:54377/hank_test
//   pnpm exec prisma db push --url "$DATABASE_URL"
//   pnpm tsx scripts/regression/background-runs.ts

import { setTimeout as sleep } from "node:timers/promises";

import { runUserMessage } from "../../src/server/agent/runtime/runUserMessage";
import {
  deliverBackgroundNotes,
  deliverBackgroundNotesIfIdle,
  loadSessionMessages,
} from "../../src/server/agent/session";
import { sayTo } from "../../src/server/contracts";
import { prisma } from "../../src/server/db/prisma";
import { JOB_SEARCH_KIND } from "../../src/server/entities/jobs/jobSearch";
import { deleteUserAccount } from "../../src/server/entities/profile/deleteUserAccount";
import { commitNegotiationAnswer } from "../../src/server/panels/commitNegotiation";
import {
  clearActiveRun,
  registerActiveRun,
  writeBetweenRuns,
} from "../../src/server/platform/agent/activeRuns";
import {
  createBackgroundRuns,
  type BackgroundRunContext,
  type NoteBlock,
} from "../../src/server/platform/runs/backgroundRun";
import {
  currentCaptureContext,
  withCaptureContext,
} from "../../src/server/platform/runs/captureContext";
import { assertUnderServerKeyCeiling } from "../../src/server/platform/runs/serverKeyBudget";
import { recordUsage } from "../../src/server/platform/runs/usage";
import { runCommitJobSearch } from "../../src/server/procedures/registry/commitJobSearch";
import { loadShortlistBoard } from "../../src/server/views/shortlistBoard";
import { SEARCH_SCOPE } from "../../src/shared/shortlistBoardScope";

import type { LoopEvent } from "../../src/shared/chatStream";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function assertLocalDatabase() {
  const url = process.env.DATABASE_URL;
  const host = url ? new URL(url).hostname : "(DATABASE_URL is not set)";
  if (!LOCAL_HOSTS.has(host)) {
    console.error(
      `This script writes rows, so it only runs against a database on this machine. DATABASE_URL points at: ${host}`,
    );
    process.exit(1);
  }
}

function cutOffFromModels() {
  delete process.env.DEEPSEEK_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  globalThis.fetch = () =>
    Promise.reject(new Error("this script makes no network calls"));
}

// ── Checks ────────────────────────────────────────────────────────────────

let failures = 0;
function check(name: string, ok: boolean, saw?: unknown) {
  console.log(`${ok ? "  ✓" : "  ✗"} ${name}`);
  if (ok) return;
  failures++;
  if (saw !== undefined) console.log(`      saw: ${JSON.stringify(saw)}`);
}

// Patient, because a busy machine can stall this process for seconds: what's
// under test is what happens, not how fast.
const PATIENCE_MS = 60_000;
async function until(what: string, holds: () => unknown): Promise<void> {
  const giveUpAt = Date.now() + PATIENCE_MS;
  while (!(await holds())) {
    if (Date.now() > giveUpAt) throw new Error(`gave up waiting: ${what}`);
    await sleep(20);
  }
}

// A promise someone else opens.
function gate(): { opened: Promise<void>; open: () => void } {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

// ── Fake work ─────────────────────────────────────────────────────────────

type Body = (ctx: BackgroundRunContext) => Promise<void>;
const bodies = new Map<string, Body>();
const starts = new Map<string, number>();

const note = (text: string): NoteBlock[] => [{ type: "text", text }];

// Shortened only where a case waits for them. The lease keeps its real length,
// so a stall can't lapse one; a case that wants a lapsed lease writes it.
const CLOCKS = {
  leaseMs: 60_000,
  heartbeatMs: 200,
  limitMs: 120_000,
  unwindMs: 300,
};

// One "server". The kind's input names the body to run, so each case brings its
// own; several servers in this one process stand in for a deploy's overlap.
function server(timing: Partial<typeof CLOCKS> = {}) {
  return createBackgroundRuns<{ fake: { body: string } }>({
    kinds: {
      fake: {
        run: async ({ body }, ctx) => {
          starts.set(body, (starts.get(body) ?? 0) + 1);
          await bodies.get(body)!(ctx);
        },
        describeEnd: (end) =>
          note(`ended: ${end.why}${"detail" in end ? ` (${end.detail})` : ""}`),
      },
    },
    deliverNotes: deliverBackgroundNotesIfIdle,
    timing: { ...CLOCKS, ...timing },
  });
}

// What a model call reports having used, as far as its price goes.
const tokens = (output: number) => ({
  input_tokens: 0,
  output_tokens: output,
  cache_creation: null,
  cache_creation_input_tokens: null,
  cache_read_input_tokens: null,
  inference_geo: null,
  server_tool_use: null,
  service_tier: null,
});

let seq = 0;
// A user with a chat of their own, so no case sees another's rows.
async function seedUser(over: { serverKeyBudgetUsd?: number } = {}) {
  const user = await prisma.user.create({
    data: {
      email: `bg-${process.pid}-${++seq}@example.test`,
      canUseServerKey: true,
      ...over,
    },
  });
  const session = await prisma.chatSession.create({
    data: { userId: user.id },
  });
  return { userId: user.id, sessionId: session.id };
}
type Who = Awaited<ReturnType<typeof seedUser>>;

const fake = (who: Who, body: string) => ({
  ...who,
  kind: "fake" as const,
  input: { body },
  label: `Fake: ${body}`,
});

async function mustStart(
  runs: ReturnType<typeof server>,
  who: Who,
  body: string,
): Promise<string> {
  const started = await runs.startBackgroundRun(fake(who, body));
  if (!started.ok) throw new Error(`${body} didn't start`);
  return started.id;
}

const lapseLease = (id: string) =>
  prisma.backgroundRun.update({
    where: { id },
    data: { leaseUntil: new Date(Date.now() - 1_000) },
  });

const row = (id: string) =>
  prisma.backgroundRun.findUniqueOrThrow({ where: { id } });

const transcript = async (sessionId: string) =>
  (
    await prisma.chatMessage.findMany({
      where: { sessionId },
      orderBy: { createdAt: "asc" },
    })
  ).map((m) => {
    const blocks = m.content as Array<{ type: string; text?: string }>;
    return `${m.role}: ${blocks.map((b) => b.text ?? b.type).join(" | ")}`;
  });

const untilAborted = (signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) resolve();
    else signal?.addEventListener("abort", () => resolve(), { once: true });
  });

// A body that works until it's told to stop, and says so.
function workUntilStopped(body: string) {
  const seen: { ctx?: BackgroundRunContext } = {};
  bodies.set(body, async (ctx) => {
    seen.ctx = ctx;
    await untilAborted(ctx.signal);
    throw new Error("aborted");
  });
  return seen;
}

// ── Cases ─────────────────────────────────────────────────────────────────

const cases: Record<string, () => Promise<void>> = {
  "Two starts of one kind at once: one runs": async () => {
    const who = await seedUser();
    const runs = server();
    workUntilStopped("race");
    const results = await Promise.all([
      runs.startBackgroundRun(fake(who, "race")),
      runs.startBackgroundRun(fake(who, "race")),
      runs.startBackgroundRun(fake(who, "race")),
    ]);
    const won = results.filter((r) => r.ok);
    check("exactly one starts", won.length === 1, results);
    check(
      "the others are told which one is going",
      results.every((r) => r.ok || r.running.label === "Fake: race"),
      results,
    );
    await until("the body starts", () => starts.has("race"));
    check("its body ran once", starts.get("race") === 1, starts.get("race"));
    for (const r of results) {
      if (r.ok) await runs.stopBackgroundRun(who.userId, r.id);
    }
    bodies.set("race again", async (ctx) => ctx.setNote(note("second")));
    const again = await runs.startBackgroundRun(fake(who, "race again"));
    check("once it's over, the next one may start", again.ok);
  },

  "A note that's ready during a chat run waits for that run to end":
    async () => {
      const who = await seedUser();
      const runs = server();
      const finish = gate();
      bodies.set("during", async (ctx) => {
        await finish.opened;
        ctx.setNote(note("the note"));
      });
      const id = await mustStart(runs, who, "during");

      // A real chat run. With no key it ends at Hank's first call, and this
      // `say` holds it open there.
      const reached = gate();
      const release = gate();
      const events: string[] = [];
      let notesAtDone: string[] = [];
      const chat = runUserMessage({
        userId: who.userId,
        sessionIdOverride: who.sessionId,
        userMessage: "hello",
        say: async (event: LoopEvent) => {
          events.push(event.type);
          if (event.type === "error") {
            reached.open();
            await release.opened;
          }
          if (event.type === "done") {
            notesAtDone = await transcript(who.sessionId);
          }
        },
      });
      await reached.opened;
      finish.open();
      await until(
        "the run ends",
        async () => (await row(id)).status === "DONE",
      );
      await sleep(150);
      const during = await transcript(who.sessionId);
      check(
        "nothing is written while the chat run is going",
        during.length === 1 && during[0] === "USER: hello",
        during,
      );
      release.open();
      await chat;
      check(
        "it's in the chat before the client is told the run is done",
        notesAtDone.at(-1) === "ASSISTANT: the note",
        { events, notesAtDone },
      );
      const after = await transcript(who.sessionId);
      check("and only once", after.length === 2, after);
    },

  "A chat run that starts while a note is being written goes after it":
    async () => {
      const who = await seedUser();
      const runs = server();
      // Someone else's run holds the chat, so the note is left owed.
      const other = new AbortController();
      registerActiveRun(who.sessionId, who.userId, other);
      bodies.set("before", async (ctx) => ctx.setNote(note("the note")));
      const id = await mustStart(runs, who, "before");
      await until(
        "the run ends",
        async () => (await row(id)).status === "DONE",
      );
      await sleep(100);
      clearActiveRun(who.sessionId, other);

      const slow = gate();
      const writing = writeBetweenRuns(who.sessionId, async () => {
        await slow.opened;
        await deliverBackgroundNotes(who.sessionId);
      });
      const chat = runUserMessage({
        userId: who.userId,
        sessionIdOverride: who.sessionId,
        userMessage: "hello",
        say: sayTo<LoopEvent>(() => {}),
      });
      await sleep(400);
      const waiting = await transcript(who.sessionId);
      check(
        "the chat run writes nothing until the note is in",
        waiting.length === 0,
        waiting,
      );
      slow.open();
      await Promise.all([writing, chat]);
      const after = await transcript(who.sessionId);
      check(
        "the user's message comes after the note",
        after.join() === "ASSISTANT: the note,USER: hello",
        after,
      );
      const { endsAwaitingUser } = await loadSessionMessages(who.sessionId);
      check("so Hank has something to answer", !endsAwaitingUser);
    },

  "Delivery asked for three times at once writes one row": async () => {
    const who = await seedUser();
    const runs = server();
    const other = new AbortController();
    registerActiveRun(who.sessionId, who.userId, other);
    bodies.set("thrice", async (ctx) => ctx.setNote(note("the note")));
    const id = await mustStart(runs, who, "thrice");
    await until("the run ends", async () => (await row(id)).status === "DONE");
    await sleep(100);
    clearActiveRun(who.sessionId, other);
    // Straight to the write, past the per-session queue in front of it: two
    // servers don't share that.
    await Promise.all([
      deliverBackgroundNotes(who.sessionId),
      deliverBackgroundNotes(who.sessionId),
      deliverBackgroundNotes(who.sessionId),
    ]);
    const after = await transcript(who.sessionId);
    check("one row", after.length === 1, after);
  },

  "A run whose server went away is taken over once": async () => {
    const who = await seedUser();
    // Its first heartbeat comes after the takeover: a server that stalled.
    const stalled = server({ heartbeatMs: 6_000 });
    const signals: AbortSignal[] = [];
    bodies.set("lapsed", async (ctx) => {
      signals.push(ctx.signal!);
      if (signals.length === 1) {
        await untilAborted(ctx.signal);
        ctx.setNote(note("from the first server"));
        return;
      }
      ctx.setNote(note("from the second server"));
    });
    const id = await mustStart(stalled, who, "lapsed");
    await until("the body starts", () => signals.length === 1);
    const first = await lapseLease(id);
    await Promise.all([
      server().resumeLapsedBackgroundRuns(),
      server().resumeLapsedBackgroundRuns(),
    ]);
    await until("the run ends", async () => (await row(id)).status === "DONE");
    const second = await row(id);
    check("one of two sweeps takes it", starts.get("lapsed") === 2, {
      bodies: starts.get("lapsed"),
    });
    check(
      "as a second attempt, under a run id of its own",
      second.attempt === 2 && second.runId !== first.runId,
      { attempt: second.attempt },
    );
    await until("the first server stops", () => signals[0].aborted);
    check("the first server's work is told to stop", signals[0].aborted);
    await until("a note is written", async () => (await row(id)).notedAt);
    // Long enough for the first server's body to have come back with its own.
    await sleep(500);
    const after = await transcript(who.sessionId);
    check(
      "only the second server's note is written",
      after.join() === "ASSISTANT: from the second server",
      after,
    );
  },

  "A run still being renewed is left alone": async () => {
    const who = await seedUser();
    const runs = server();
    workUntilStopped("healthy");
    const id = await mustStart(runs, who, "healthy");
    // The next heartbeat is what brings it back, ahead of any sweep.
    await lapseLease(id);
    await until(
      "the lease is renewed",
      async () => (await row(id)).leaseUntil > new Date(),
    );
    await server().resumeLapsedBackgroundRuns();
    const still = await row(id);
    check(
      "it's still on its first attempt",
      still.status === "RUNNING" && still.attempt === 1,
      { status: still.status, attempt: still.attempt },
    );
    await runs.stopBackgroundRun(who.userId, id);
  },

  "A run that has died three times isn't tried again": async () => {
    const who = await seedUser();
    bodies.set("fatal", async () => {});
    const { id } = await prisma.backgroundRun.create({
      data: {
        ...who,
        kind: "fake",
        input: { body: "fatal" },
        label: "Fake: fatal",
        runningKey: `${who.userId}:fake`,
        leaseUntil: new Date(Date.now() - 1_000),
        runId: `dead-${process.pid}`,
        attempt: 3,
      },
    });
    await server().resumeLapsedBackgroundRuns();
    const after = await row(id);
    check(
      "it ends as failed",
      after.status === "FAILED" && after.runningKey === null,
      { status: after.status },
    );
    check("its body never ran", !starts.has("fatal"));
    const said = await transcript(who.sessionId);
    check(
      "and the chat is told",
      said.length === 1 && said[0].includes("ended: failed"),
      said,
    );
  },

  "Stopping the chat leaves the run going, and stopping the run leaves the chat":
    async () => {
      const who = await seedUser();
      const runs = server();
      const seen = workUntilStopped("independent");
      const chatRun = new AbortController();
      registerActiveRun(who.sessionId, who.userId, chatRun);
      const id = await mustStart(runs, who, "independent");
      await until("the body starts", () => seen.ctx !== undefined);
      chatRun.abort();
      clearActiveRun(who.sessionId, chatRun);
      await sleep(100);
      check("the run goes on", !seen.ctx!.signal!.aborted);

      const nextChatRun = new AbortController();
      registerActiveRun(who.sessionId, who.userId, nextChatRun);
      const elsewhere = await seedUser();
      check(
        "someone else can't stop it",
        (await runs.stopBackgroundRun(elsewhere.userId, id)) === null &&
          !seen.ctx!.signal!.aborted,
      );
      await runs.stopBackgroundRun(who.userId, id);
      check("Stop reaches the work", seen.ctx!.signal!.aborted);
      check("and not the chat", !nextChatRun.signal.aborted);
      clearActiveRun(who.sessionId, nextChatRun);
      const stopped = await row(id);
      check("it ends as stopped", stopped.status === "STOPPED");
    },

  "What the work spends is filed under its own run": async () => {
    const who = await seedUser();
    const runs = server();
    let reportsToChatRun = true;
    bodies.set("spends", async () => {
      reportsToChatRun = currentCaptureContext().signOfLife !== undefined;
      await recordUsage({
        ...who,
        operation: "scan_job",
        model: "deepseek-flash",
        usage: tokens(10),
      });
    });
    const id = await withCaptureContext(
      {
        runId: "chat-run",
        messageId: "chat-message",
        parentToolUseId: "tool",
        signOfLife: () => {},
      },
      () => mustStart(runs, who, "spends"),
    );
    await until("the run ends", async () => (await row(id)).status === "DONE");
    const usage = await prisma.tokenUsage.findFirstOrThrow({
      where: { userId: who.userId },
    });
    const { runId } = await row(id);
    check(
      "the usage row carries the background run's id",
      usage.runId === runId,
      {
        usage: usage.runId,
        runId,
      },
    );
    check(
      "and nothing of the chat run it was started from",
      usage.messageId === null && usage.parentToolUseId === null,
      { messageId: usage.messageId, parentToolUseId: usage.parentToolUseId },
    );
    check(
      "and its work doesn't count as that chat run getting anywhere",
      !reportsToChatRun,
    );
  },

  "Work that won't finish is ended for it": async () => {
    const [slow, stubborn, late, spender] = await Promise.all([
      seedUser(),
      seedUser(),
      seedUser(),
      seedUser({ serverKeyBudgetUsd: 1 }),
    ]);
    const hurried = server({ limitMs: 400 });
    workUntilStopped("slow");
    bodies.set("stubborn", () => new Promise(() => {}));
    bodies.set("late", async (ctx) => {
      ctx.setNote(note("all done"));
      throw new Error("broke after saying so");
    });
    bodies.set("spender", async (ctx) => {
      // What asking for the server's key does, ahead of every call.
      await assertUnderServerKeyCeiling(spender.userId, 1);
      await recordUsage({
        ...spender,
        operation: "scan_job",
        model: "deepseek-flash",
        usage: tokens(1_000_000_000),
      });
      await untilAborted(ctx.signal);
      throw new Error("aborted");
    });
    const ids = await Promise.all([
      mustStart(hurried, slow, "slow"),
      mustStart(hurried, stubborn, "stubborn"),
      mustStart(server(), late, "late"),
      mustStart(server(), spender, "spender"),
    ]);
    await until("they all end", async () =>
      (await Promise.all(ids.map(row))).every((r) => r.status !== "RUNNING"),
    );
    const [a, b, c, d] = await Promise.all(ids.map(row));
    const says = (r: typeof a) => JSON.stringify(r.note);
    check(
      "past its time limit: failed",
      a.status === "FAILED" && says(a).includes("limit"),
      a.note,
    );
    check("even if it never comes back", b.status === "FAILED", b.note);
    check(
      "one that breaks after leaving its note didn't finish",
      c.status === "FAILED" && !says(c).includes("all done"),
      c.note,
    );
    check(
      "out of free usage: stopped, and it says why",
      d.status === "STOPPED" && says(d).includes("out_of_usage"),
      d.note,
    );
  },

  "The search's board can't be settled while a search is adding to it":
    async () => {
      const who = await seedUser();
      const search = await prisma.jobSearch.create({
        data: { ...who, direction: "baker roles" },
      });
      const job = await prisma.job.create({
        data: {
          title: "Baker",
          slug: `bg-baker-${process.pid}`,
          company: {
            create: {
              name: `Bakery ${process.pid}`,
              slug: `bg-bakery-${process.pid}`,
            },
          },
        },
      });
      await prisma.jobInteraction.create({
        data: {
          userId: who.userId,
          jobId: job.id,
          status: "SCANNED",
          jobSearchId: search.id,
          agentVerdict: "PASS",
          placementVerdict: "PASS",
          stanceAt: new Date(),
        },
      });
      const running = await prisma.backgroundRun.create({
        data: {
          ...who,
          kind: JOB_SEARCH_KIND,
          input: {},
          label: "Role search: baker roles",
          runningKey: `${who.userId}:${JOB_SEARCH_KIND}`,
          leaseUntil: new Date(Date.now() + 60_000),
          runId: `search-${process.pid}`,
        },
      });
      const state = async () =>
        JSON.stringify([
          await prisma.jobInteraction.findMany({
            where: { userId: who.userId },
          }),
          await prisma.jobSearch.findUnique({ where: { id: search.id } }),
          await prisma.shortlistDecision.count({
            where: { userId: who.userId },
          }),
        ]);
      const press = () =>
        commitNegotiationAnswer.answer(
          { panel: "shortlist-board", search: true },
          { ...who, say: sayTo(() => {}) },
        );
      const before = await state();
      const said: string[] = [];
      const outcome = await runCommitJobSearch({
        ...who,
        say: sayTo((event) => {
          said.push(event.type);
        }),
      });
      check(
        "settling changes nothing and says so",
        (await state()) === before && said.join() === "text" && !outcome.next,
        { said, outcome },
      );
      check(
        "the board says it's still being added to",
        (await loadShortlistBoard(who.userId, SEARCH_SCOPE))?.searching ===
          true,
      );
      check(`the panel's button is refused`, (await press()) === null);
      await prisma.backgroundRun.update({
        where: { id: running.id },
        data: { status: "DONE", runningKey: null },
      });
      check(
        "once the search is over, it settles",
        (await press())?.next?.kind === "commit_job_search",
      );
      await runCommitJobSearch({ ...who, say: sayTo(() => {}) });
      check("and the role it passed on closes", (await state()) !== before);
    },

  "An account can't be deleted with a run going": async () => {
    const who = await seedUser();
    const runs = server();
    workUntilStopped("deleting");
    const id = await mustStart(runs, who, "deleting");
    const refused = await deleteUserAccount(who.userId);
    check(
      "refused while it's going",
      !refused.ok && refused.reason === "run_active",
      refused,
    );
    await runs.stopBackgroundRun(who.userId, id);
    const deleted = await deleteUserAccount(who.userId);
    check("deleted once it's over", deleted.ok, deleted);
    check(
      "and its runs with it",
      (await prisma.backgroundRun.count({ where: { userId: who.userId } })) ===
        0,
    );
  },
};

async function main() {
  assertLocalDatabase();
  cutOffFromModels();
  const only = process.argv[2]?.toLowerCase();
  for (const [name, run] of Object.entries(cases)) {
    if (only && !name.toLowerCase().includes(only)) continue;
    console.log(`\n${name}:`);
    try {
      await run();
    } catch (err) {
      check(err instanceof Error ? err.message : String(err), false);
    }
  }
  console.log(failures ? `\n${failures} FAILED` : "\nAll passed.");
  await prisma.$disconnect();
  process.exit(failures ? 1 : 0);
}

void main();
