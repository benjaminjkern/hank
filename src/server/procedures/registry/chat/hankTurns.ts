// The `hank` entry: Hank takes the turn. Loops agent turns until he stops
// calling tools or hands off — a handoff tool queued an Entry, which is this
// step's `next`. There is no other way out of here into deterministic work: a
// turn where he just chatted (answered, asked, ran reads or record-only writes)
// ends with his reply standing and nothing queued.
//
// Ending his loop on a handoff is also the guard against a free post-action
// turn, where he'd narrate (and invent) a surface the procedure hasn't drawn yet.
//
// Every turn opens by delivering anything the user sent while he was working,
// so a message typed mid-task is in front of him on his next call. One that
// arrives while he's writing his final reply keeps the loop going for one more
// turn: it's theirs to have answered, and he's the one who answers it.
//
// This lives in procedures/ rather than agent/runtime/ because it makes product
// calls: which prompt body to run (profile intake is a derived per-turn switch,
// not a mode) and what's on screen. `runtime/` streams and persists a turn and
// knows none of that.

import { buildHankSystem } from "@/server/agent/hank";
import { loadHankBackgroundRunsContext } from "@/server/agent/hank/backgroundRunsContext";
import { loadHankDiscoveryContext } from "@/server/agent/hank/discoveryContext";
import { loadHankDueContext } from "@/server/agent/hank/dueContext";
import { loadHankProfileContext } from "@/server/agent/hank/profileContext";
import { loadHankShortlistBoardContext } from "@/server/agent/hank/shortlistBoardContext";
import { loadHankWatchlistContext } from "@/server/agent/hank/watchlistContext";
import {
  runHankTurn,
  type TranscriptInfo,
} from "@/server/agent/runtime/runHankTurn";
import type {
  Entry,
  ProfileGaps,
  Segment,
  StepArgs,
  StepOutcome,
} from "@/server/contracts";
import { isProfileObviouslyReadyToSearch } from "@/server/entities/profile/profileInventory";
import { hasQueuedMessages } from "@/server/platform/agent/activeRuns";
import { loadRecentClientErrors } from "@/server/platform/clientEvents/recent";
import { procedure } from "@/server/procedures/lib/procedure";
import { nowMs } from "@/shared/utils/now";

import { deliverQueuedMessages } from "./deliverQueuedMessages";
import { outOfTime } from "./outOfTime";

// Cap on agent turns within one step. Headroom for the CRUD-heavy case
// (create_job × N + log_event × N).
const MAX_AGENT_LOOPS = 20;

// Working this long without a word to the user, Hank opens his next turn by
// saying where things stand, then carries on.
const REPORT_PROGRESS_AFTER_MS = 3 * 60_000;

type HankTurnsArgs = StepArgs & {
  // The synthetic opening when there's no user row to answer (see Entry).
  nudge?: string;
  profileGaps?: ProfileGaps;
  // The right panel's URL path, so "this one" resolves to what's on screen.
  panelPath?: string;
};

export const runHankTurns = procedure(
  "hank_turns",
  async (args: HankTurnsArgs): Promise<StepOutcome> => {
    // Derived once per step (a Postgres read of the profile slots, no LLM): does
    // the profile still not say what they're looking for? Picks the prompt body.
    const profileIntake = !(await isProfileObviouslyReadyToSearch(args.userId));

    let next: Entry | undefined;
    // The first company a tool ended wins; N closes in one step is still one
    // wrap-up, which the chat loop runs once for the whole message anyway.
    let ended: Segment | undefined;
    // Where the user's panel is. A message they sent mid-run says where it was
    // when they sent it, which is the newer answer.
    let panelPath = args.panelPath;
    let lastSpokeAt = nowMs();
    // Each agent turn reads the rows the previous one wrote — its tool results,
    // and any message delivered between them.
    /* eslint-disable no-await-in-loop */
    for (let loop = 0; loop < MAX_AGENT_LOOPS; loop++) {
      // No room for another turn. Naming himself as what's next hands the rest to
      // the chat loop, which is where running out of time is said.
      if (loop > 0 && outOfTime(args.deadlineAt)) {
        next = { kind: "hank" };
        break;
      }
      const silentForMs = nowMs() - lastSpokeAt;
      const delivered = await deliverQueuedMessages(args);
      panelPath = delivered.panelPath ?? panelPath;
      const turn = await runHankTurn({
        ...args,
        buildSystem: (info) =>
          buildTurnSystem(
            {
              ...args,
              panelPath,
              ...(silentForMs >= REPORT_PROGRESS_AFTER_MS
                ? { silentForMs }
                : {}),
            },
            profileIntake,
            info,
          ),
        turnIndex: loop,
        // He answers the nudge once, on the first turn. After that it only
        // stands in for the user row a cold start doesn't have.
        ...(args.nudge
          ? loop === 0
            ? { openingNudge: args.nudge }
            : { unstoredOpening: args.nudge }
          : {}),
      });
      // Stop means stop: nothing he queued runs.
      if (turn.stopped) return { stopped: true };
      if (turn.spoke) lastSpokeAt = nowMs();
      for (const d of turn.dispatched) ended ??= d.result?.ended;
      if (turn.queued) {
        next = turn.queued;
        break;
      }
      if (!turn.agentCalledTool && !hasQueuedMessages(args.sessionId)) break;
    }
    /* eslint-enable no-await-in-loop */

    return { ...(next ? { next } : {}), ...(ended ? { ended } : {}) };
  },
);

// Assemble Hank's system prompt for this turn. Rebuilt per agent loop because
// the watchlist hint + client-error block go stale as the turn does work.
async function buildTurnSystem(
  args: HankTurnsArgs & { silentForMs?: number },
  profileIntake: boolean,
  transcript: TranscriptInfo,
) {
  const [
    watchlist,
    recentClientErrors,
    profileContext,
    shortlistBoards,
    discoveryList,
    dueItems,
    backgroundRuns,
  ] = await Promise.all([
    loadHankWatchlistContext(args.userId),
    loadRecentClientErrors(args.sessionId),
    loadHankProfileContext(args.userId),
    loadHankShortlistBoardContext(args.userId),
    loadHankDiscoveryContext(args.userId),
    loadHankDueContext(args.userId, args.timeZone),
    loadHankBackgroundRunsContext(args.userId),
  ]);
  return buildHankSystem({
    profileIntake,
    profileGaps: args.profileGaps,
    timeZone: args.timeZone,
    watchlist,
    recentClientErrors,
    profileContext,
    shortlistBoards,
    discoveryList,
    dueItems,
    backgroundRuns,
    panelPath: args.panelPath,
    silentForMs: args.silentForMs,
    // The "picking up where we left off" banner — on iff Hank has already said
    // something in this session. (Focus is ephemeral: Hank works from the
    // conversation, the clickable chips, and what's on screen.)
    continuing: transcript.assistantHasSpoken,
  });
}
