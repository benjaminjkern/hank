// Put a shortlist board on screen: the company walkthrough's Step 2, and the
// last step of a role search (jobSearch/). A board is one company's roles or the
// search's (BoardScope); everything below is the same for both but the words. A
// search runs in the background, so its board isn't on the panel when these are
// read: its words never say where on screen to look, and it adds the link.
//
// The board is a persisted negotiation over JobInteraction stance columns: the
// seed writes one stance per pool row, the user edits from the panel, Hank
// edits via update_shortlist_proposal, and commit_shortlist ends it. Nothing
// in here changes a status.
//
// The POOL decides whether the ranker runs, no persisted step pointer: any
// unstanced pool row gets ranked whenever the board comes up — a fresh seed
// when nothing is stanced yet, a merge into the open board when late arrivals
// joined a round in progress (a new scan survivor, an application released
// back to the pool). An open board with an empty pool re-shows as it stands
// (free — no LLM, so no re-emit guard is needed). A `direction` rides in as
// the ranker's extraContext for a fresh ranking on those terms.

import { statusEvent, sayUiEvents } from "@/server/contracts";
import type { Say } from "@/server/contracts";
import { prisma } from "@/server/db/prisma";
import { markCompanyShortlisting } from "@/server/entities/companies/markCompanyStatus";
import {
  boardScopeWhere,
  onBoardWhere,
} from "@/server/entities/jobs/shortlistPool";
import { buildShortlistBoardEvents } from "@/server/panels/showEvents";
import type { RunContext } from "@/server/platform/runContext";
import { procedure } from "@/server/procedures/lib/procedure";
import { runSubAgent } from "@/server/subagents/lib/runSubAgent";
import {
  shortlistJobsSubAgent,
  type ShortlistCandidate,
  type ShortlistJobsOutput,
} from "@/server/subagents/registry/shortlistJobs";
import { countBoard, type BoardCounts } from "@/server/views/shortlistBoard";
import type { BoardScope } from "@/shared/shortlistBoardScope";
import type { ShortlistBoardView } from "@/shared/views/shortlistBoard";

import { loadShortlistJobsInput } from "./loadShortlistJobsInput";
import { seedBoardStances } from "./seedBoardStances";

export type ShortlistArgs = RunContext & {
  sessionId: string;
  say: Say;
  // Free-text steer for this round ("infra roles only", "I really need
  // remote"), forwarded from company_walkthrough's `direction`. Its presence is
  // also the "the user wants a FRESH ranking" signal: the seed re-runs on those
  // terms instead of re-showing the board as it stands.
  direction?: string;
};

function describeSeed(
  scope: BoardScope,
  proposalNote: string | null,
  counts: BoardCounts,
  // Set when the ranker merged late arrivals into a board already on the
  // table, so the message says what just changed instead of re-announcing the
  // whole board as new.
  mergedCount?: number,
): string {
  const parts: string[] = [];
  if (scope.kind === "search") parts.push("Your role search is done.");
  if (mergedCount) {
    parts.push(
      mergedCount === 1
        ? "One more role needed a call since the board went up — I've ranked it in with the rest."
        : `${mergedCount} more roles needed a call since the board went up — I've ranked them in with the rest.`,
    );
  }
  if (proposalNote?.trim()) parts.push(proposalNote.trim());
  const pieces = [
    `${counts.picked} I'd apply to`,
    ...(counts.borderline > 0 ? [`${counts.borderline} worth a look`] : []),
    ...(counts.closing > 0 ? [`${counts.closing} I'd pass on`] : []),
  ];
  const board =
    scope.kind === "search" ? "The board" : "The board on the right";
  parts.push(
    `${board} has every role with where I landed and why — ${pieces.join(", ")}. Change anything you disagree with (or tell me and I'll move it), and when it looks right I'll lock it in.`,
  );
  return parts.join("\n\n");
}

// Nothing came out worth applying to. The panel says one line and stops, so the
// explanation lives HERE: what got looked at, why none of it landed, and what
// settling actually does. A user who just watched a company produce nothing is
// owed the reasoning, and chat is the surface with room for it.
//
// Holds are named apart from passes because they mean different things to the
// user: a hold survives the settle, a pass doesn't.
function describeNothingPicked(
  board: ShortlistBoardView,
  counts: BoardCounts,
  proposalNote: string | null,
): string {
  // Everything not in the closing pile (picked is 0 on this branch) — holds
  // and anything else that survives the settle.
  const kept = counts.total - counts.closing;
  const looked =
    counts.total === 1 ? "the one role" : `all ${counts.total} roles`;
  const scope = board.scope;
  const lead =
    proposalNote?.trim() ||
    (scope.kind === "company"
      ? `I went through ${looked} at ${scope.companyName} and there's nothing here I'd tell you to apply to right now.`
      : `I went through ${looked} the search turned up and there's nothing I'd tell you to apply to right now.`);
  const held =
    kept > 0
      ? ` ${kept === 1 ? "One I've held" : `${kept} I've held`} rather than closed — worth keeping, just not worth an application today.`
      : "";
  // What settling DOES is the one thing this message must not leave vague:
  // with nothing kept, it marks the company caught up; with holds, those stay
  // and the caught-up call is the user's next. A search has no company to
  // mark, and with nothing picked it adds none to the watchlist either: the
  // holds stay in the search.
  const settle =
    scope.kind === "search"
      ? kept === 0
        ? "Nothing's closed yet. If I've got one wrong, mark it and I'll pull it back. Otherwise settle it — that closes these out and adds nothing to your watchlist. Tell me what to search for differently and I'll look again."
        : `Nothing's closed yet. If I've got one wrong, mark it and I'll pull it back. Settling closes the passes and keeps the held ${kept === 1 ? "one" : "ones"} in your role search, where the next search will weigh ${kept === 1 ? "it" : "them"} again. Nothing joins your watchlist until you pick a role.`
      : kept === 0
        ? `Nothing's closed yet. If I've got one wrong, mark it and I'll pull it back. Otherwise settle it — that closes these out and marks ${scope.companyName} caught up, and I'll read their board again next time we go through them.`
        : `Nothing's closed yet. If I've got one wrong, mark it and I'll pull it back. Settling closes the passes and keeps the held ${kept === 1 ? "one" : "ones"} — then it's your call to work one of those or mark ${scope.companyName} caught up.`;
  return [
    lead,
    `They're all on the ${scope.kind === "search" ? "board" : "right"} with my reasoning on each, strongest first — including the ones I ruled out early, so you can see what I passed over and why.${held}`,
    settle,
  ].join("\n\n");
}

// Roles whose application was started and abandoned, called out by name.
//
// Deterministic rather than left to the ranker's prose: WHICH roles those are is
// a fact the pool already carries, and a round that quietly re-ranked one the
// user had committed to — possibly down into the closing pile — is the thing
// this exists to prevent. The ranker's own opinion for each is already on its
// board row; this only guarantees the user is told the history is in play, and
// invites the correction only they can make ("I actually did apply to that").
function describeUnfinished(
  candidates: ShortlistCandidate[],
  picks: ShortlistJobsOutput,
): string | null {
  const started = candidates.filter((c) => c.unfinishedApplication);
  if (started.length === 0) return null;
  const picked = new Set(picks.pickedJobIds);
  const passed = new Set(picks.passedJobIds);
  const lines = started.map((c) => {
    const where = picked.has(c.id)
      ? "still near the top"
      : passed.has(c.id)
        ? "in the closing pile now"
        : "held rather than picked";
    return `- **${c.title}** — ${where}.`;
  });
  return [
    started.length === 1
      ? "One thing before you mark it up: you'd started an application here and never sent it."
      : `One thing before you mark it up: you'd started ${started.length} applications here and never sent them.`,
    ...lines,
    "If you actually applied to any of these, say so and I'll record it — otherwise they're yours to re-decide like anything else on the board.",
  ].join("\n");
}

function describeReshow(board: ShortlistBoardView): string {
  const { picked, borderline } = countBoard(board);
  const pieces = [
    `${picked} pick${picked === 1 ? "" : "s"}`,
    ...(borderline > 0 ? [`${borderline} still up in the air`] : []),
  ];
  const left =
    board.scope.kind === "company"
      ? `We left the shortlist at ${board.scope.companyName} open`
      : "Your role search turned up nothing new worth adding. The board from before is still open";
  return `${left} — ${pieces.join(" and ")} on the board. Take a look and tell me what to change, or say the word and I'll lock it in.`;
}

export const runShortlist = procedure(
  "shortlist",
  async (args: ShortlistArgs & { scope: BoardScope }): Promise<void> => {
    const { userId, scope } = args;
    // An open board IS the company's status, however it got there. A search's
    // board belongs to no company until it is settled.
    const markShortlisting = async () => {
      if (scope.kind === "company") {
        await markCompanyShortlisting(scope.companyId, userId);
      }
    };

    // The pool read comes FIRST, even over an open board: a row that entered the
    // pool after the seed (a fresh scan survivor, an application released back)
    // would otherwise sit on the board with no stance and no reason, invisible to
    // the ranker until the round ended. Empty pool + open board is the pure
    // re-show, and the loader answers that in two cheap queries.
    const context = await loadShortlistJobsInput({
      userId,
      scope,
      extraContext: args.direction,
    });
    if (!context.ok) {
      // Nothing left to rank — but the earlier passes have already stanced
      // everything they ruled out, so the board is on the table either way. From
      // the user's side prescan, scan and shortlist are one step, and where the
      // pool happened to empty must not decide whether they get a screen.
      const stanced = await prisma.jobInteraction.count({
        where: { userId, ...boardScopeWhere(scope), ...onBoardWhere() },
      });
      if (stanced === 0) {
        await args.say({
          type: "text",
          text: `There's nothing read-and-ready to shortlist here right now.`,
        });
        return;
      }
      // A board that outlives the run that seeded it would otherwise never
      // pick the status up.
      await markShortlisting();
      const { events, board } = await buildShortlistBoardEvents(userId, scope);
      await sayUiEvents(args.say, events);
      if (board) {
        const counts = countBoard(board);
        await args.say({
          type: "text",
          text:
            counts.picked === 0
              ? describeNothingPicked(board, counts, null)
              : describeReshow(board),
        });
      }
      return;
    }
    const n = context.input.candidates.length;
    await args.say(
      statusEvent(
        `Weighing ${n} role${n === 1 ? "" : "s"} against your thesis…`,
      ),
    );
    const result = await runSubAgent(
      shortlistJobsSubAgent,
      context.input,
      args,
    );
    if (!result.ok) {
      console.warn(`[runShortlist] shortlist_jobs failed: ${result.error}`);
      await args.say({
        type: "text",
        text: "I couldn't finish weighing these roles just now. Try again in a moment.",
      });
      return;
    }
    const picks = result.output;

    const openBoard = context.input.openBoard ?? [];
    await seedBoardStances({
      userId,
      candidates: context.input.candidates,
      pickCeiling: context.input.pickCeiling,
      picks,
      // Picks already standing on the open board share the ceiling with this
      // call's — the ranker was told so, and the cap enforces it.
      existingPickCount: openBoard.filter((r) => r.stance === "pick").length,
    });
    // The board is now open and waiting on the user — the one stretch of a
    // company's life where the next move is theirs, so it says so.
    await markShortlisting();

    // Describe the BOARD, not the ranker's own tally: the roles the earlier passes
    // ruled out are on that screen too, and they're what made "1 I'd pass on" sit
    // above a pile of forty.
    const { events, board } = await buildShortlistBoardEvents(userId, scope);
    await sayUiEvents(args.say, events);
    const counts = board
      ? countBoard(board)
      : { picked: 0, borderline: 0, closing: 0, total: 0 };
    // Nothing PICKED is the branch, not nothing kept: a round whose survivors are
    // all holds has produced nothing to work on either, and saying "here's your
    // shortlist" over it is the thing that made an empty round feel like a
    // shrug. Holds get named inside that explanation rather than counted as a
    // result.
    const body =
      board && counts.picked === 0
        ? describeNothingPicked(board, counts, picks.proposalNote)
        : describeSeed(
            scope,
            picks.proposalNote,
            counts,
            // Passes alone aren't a board that was already up: the first read
            // of these same roles leaves its passes there minutes earlier.
            openBoard.some((r) => r.stance !== "pass") ? n : undefined,
          );
    const unfinished = describeUnfinished(context.input.candidates, picks);
    await args.say({
      type: "text",
      text: unfinished ? `${body}\n\n${unfinished}` : body,
    });
  },
);
