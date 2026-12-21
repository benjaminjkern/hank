// Which board a shortlist round is on: one company's, or the role search's. A
// role sits on exactly one — a row carrying a `jobSearchId` is the search's and
// off its company's board until the search is committed — which is what keeps a
// role in one open round at most. The server turns a scope into rows with
// `boardScopeWhere` (entities/jobs/shortlistPool.ts); the client uses it to say
// which board an edit is for.

export type BoardScope =
  { kind: "company"; companyId: string } | { kind: "search" };

export const SEARCH_SCOPE: BoardScope = { kind: "search" };

export function companyScope(companyId: string): BoardScope {
  return { kind: "company", companyId };
}

// The board one role's row is on: the search's while it carries a search id,
// else its company's. A role with no company and no search is on no board.
export function boardScopeOf(row: {
  jobSearchId: string | null;
  companyId: string | null;
}): BoardScope | null {
  if (row.jobSearchId) return SEARCH_SCOPE;
  return row.companyId ? companyScope(row.companyId) : null;
}

// One string per board, for telling two scopes apart (is the board on screen
// the one that just changed?).
export function boardScopeKey(scope: BoardScope): string {
  return scope.kind === "company" ? `company:${scope.companyId}` : "search";
}

// The board's read endpoint; its edit endpoint is this plus `/edit`.
export function shortlistBoardApi(scope: BoardScope): string {
  return scope.kind === "company"
    ? `/api/companies/${scope.companyId}/shortlist-board`
    : "/api/job-search/board";
}
