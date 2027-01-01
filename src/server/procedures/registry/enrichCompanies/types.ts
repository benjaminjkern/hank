// What the enrich chain is handed and what it reports back, per company and per
// batch.

import type { RunContext } from "@/server/platform/runContext";
import type { AmbiguousCompanyCandidate } from "@/server/subagents/registry/companyBasicInfo";

// One company to enrich. `context` (a disambiguating hint / suggestion
// reasoning) and `candidateUrl` (a board URL discovery already found; without
// one, a link already on a never-looked-up row stands in) are forwarded to the
// URL hunter; `resolved` skips the hunt entirely because the
// user already picked which company a colliding name meant.
export type CompanyToEnrich = {
  companyId: string;
  slug: string;
  name: string;
  context?: string;
  candidateUrl?: string;
  resolved?: {
    canonicalName: string;
    sourceUrl: string;
    shortDescription: string;
  };
};

// What the two watchlist-add entries (the checklist commit and the
// disambiguation tail) are handed. Same shape as EnrichCompaniesArgs minus the
// batch, because both work out their own list before calling the chain.
export type WatchlistAddArgs = RunContext & { sessionId: string };

export type EnrichCompaniesArgs = WatchlistAddArgs & {
  companies: CompanyToEnrich[];
  // Re-hunt + re-verify even when both flags are stamped. Use when the details
  // on file look wrong, not to fill gaps — gaps fill themselves.
  force?: boolean;
  concurrency?: number;
};

// What enriching ONE company produced.
//
// Which outcomes WRITE a status is the whole contract here: `cannot_scrape`
// and `no_board` are findings about the company, so the chain lands BLOCKED
// itself and no caller can forget to — on the user's watchlist entry, when
// they have one; a role search looks up companies nobody is following yet. `hunter_failed` is transient (an API
// error, a timeout, a board that was rate limiting us) and `ambiguous` needs a
// human, so both leave the row untouched and hand the decision back — the batch
// renders a picker for one and retries the other; the walkthrough has no picker
// to render mid-flow, so it sets an ambiguous name aside and leaves a failed
// lookup exactly where it was.
export type EnrichOutcome =
  | {
      kind: "enriched";
      hunted: boolean;
      logoVerified: boolean;
      sourceUrl: string | null;
      // Set when the hunted board already had a Company row: the hunted row was
      // merged into it, and the result names that one. `alreadyOnWatchlist`
      // says the user was watching it before, so nothing was added for them.
      mergedIntoExisting: { alreadyOnWatchlist: boolean } | null;
    }
  | { kind: "already_enriched" }
  // Chain wrote BLOCKED / CANNOT_SCRAPE: there's a board, or might be, and
  // nothing could read it.
  | { kind: "cannot_scrape"; reason: string }
  // Chain wrote BLOCKED / NO_PUBLIC_BOARD — or NO_OWN_BOARD when `parentCompany`
  // is set. Nothing to read, so nothing a re-check would change. `reason` is
  // written for the user.
  | { kind: "no_board"; reason: string; parentCompany: string | null }
  // Chain wrote nothing — the caller decides.
  | { kind: "ambiguous"; candidates: AmbiguousCompanyCandidate[] }
  | { kind: "hunter_failed"; error: string }
  // The Company row vanished between the caller reading it and the chain
  // running (removed from another tab).
  | { kind: "not_found" };

export type CompanyEnrichResult = {
  // The company the chain ENDED on — differs from the input id when the hunted
  // row was merged into the one that already held its board.
  companyId: string;
  // Best name to show the user: the hunter's canonical name once there is one,
  // else what the caller asked about.
  name: string;
  outcome: EnrichOutcome;
};

export type EnrichProgressEvent =
  | { type: "company_started"; companyId: string; name: string }
  | { type: "company_done"; result: CompanyEnrichResult };

export type EnrichCompaniesResult = {
  results: CompanyEnrichResult[];
  // What the run had no time left for, exactly as it was asked for. Nothing was
  // written for these.
  notReached: CompanyToEnrich[];
};
