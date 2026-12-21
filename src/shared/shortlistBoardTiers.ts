// The shortlist board's tier vocabulary — what groups a board has, in what
// order, and which of them a commit CLOSES.
//
// It lives in `shared/` because both sides need the same answer as a VALUE: the
// panel draws the groups, and the chat line that introduces a board tallies them
// the same way (quoting the ranker's own count said "1 I'd pass on" beside a
// pile of forty, since the ranker never saw the roles the earlier passes had
// already ruled out). The board's payload loader is server code that opens a
// database connection, so a client component reaching in for this map pulled the
// Prisma runtime into the browser bundle and the whole dashboard route stopped
// compiling — a vocabulary two tiers share belongs in neither of them.
//
// Nothing but `pnpm run build` catches that: tsc resolves the module happily and
// ESLint's boundaries plugin governs `src/server/` internals, not the client
// edge. Same reason panelMode.ts sits apart from chatStore.

import type { BoardScope } from "./shortlistBoardScope";

export type ShortlistBoardTier =
  // The negotiation (pool rows, by PLACEMENT — see placementVerdict: a row the
  // user just re-marked stays in its old group until their next message):
  | "picks" // apply to these
  | "borderline" // worth a look; not recommended
  | "pass" // recommend against; closes at commit
  | "undecided" // on the board with no stance — nobody has called it yet
  // Still in the running, just not part of this round's ranking:
  | "notReadYet" // NEW — surfaced but the body was never read
  | "onHold"; // deliberately deferred for a reason of its own

// Render order. `pass` is the one the panel collapses, and it is exactly what
// committing this board CLOSES — including the roles the automatic passes ruled
// out, which carry an ordinary PASS stance rather than a tier of their own.
// Everything above survives the commit in some form, which is why "not read yet"
// and "on hold" sit with the live groups — they're still in play, they just
// haven't been ranked.
export const SHORTLIST_BOARD_TIERS: ShortlistBoardTier[] = [
  "picks",
  "borderline",
  "undecided",
  "notReadYet",
  "onHold",
  "pass",
];

// The board groups its rows by what COMMITTING does to them. `keep` survives it
// onto the user's own list; `discard` is closed by it. A role search has a third
// outcome: only its picks join the watchlist, and everything else still in play
// `stay`s in the search for the next one to rank again.
export type BoardGroup = "keep" | "stay" | "discard";

export function boardGroupOf(
  tier: ShortlistBoardTier,
  board: BoardScope["kind"],
): BoardGroup {
  if (tier === "pass") return "discard";
  if (board === "search" && tier !== "picks") return "stay";
  return "keep";
}
