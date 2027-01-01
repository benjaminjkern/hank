import type { RunContext } from "@/server/platform/runContext";

import type { Say } from "./events";

// What runs next, and how a step says so — the whole routing vocabulary of one
// chat message.
//
// An Entry names a procedure to run and the arguments it needs. Four things
// produce one: a widget answer or panel commit (the user clicked), a handoff
// tool (Hank queued it), a step that finished (it handed off), and the chat loop
// itself when a message has nothing else to run on. Each kind is named for the
// procedure it enters — which, where Hank can queue it, is also his tool's name.
//
// Never persisted. A procedure that needs the user ends the message; their
// answer comes back as a new message and re-enters through an Entry, and every
// procedure re-derives its position from the database rather than from a step
// number. That is what keeps the queue from outliving the message.
//
// A message whose work outlasts one run is carried on in the next
// (continuation.ts), and the Entry goes with it. `underWay` on a kind is what
// that procedure can't re-derive: where it had got to when it stood down. Only
// the procedure itself sets it, on the Entry it returns as its own `next`.
export type Entry =
  // Walk one company's ladder. `direction` is a free-text steer for its
  // shortlist rung ("infra roles only"): present means a FRESH round on those
  // terms, absent means plain resume. `continuation` marks the tail of work
  // already in motion there (a commit, a submitted application) — it surfaces
  // what exists and never starts work, so the board-scrape rung is skipped.
  // `revive` is the user's yes to bringing a CLOSED / BLOCKED company back:
  // without it the walkthrough asks; with it the walkthrough revives.
  | {
      kind: "company_walkthrough";
      companyId: string;
      direction?: string;
      continuation?: true;
      revive?: true;
    }
  // Work one role: form → draftable answers → self-review → wait for submit.
  // `freshEntry` = the user deliberately picked it this message, so a role with
  // nothing left to draft still says where it stands instead of going silent.
  | { kind: "work_on_job"; jobId: string; freshEntry?: true }
  // A lead with no company yet. Nothing runs for it beyond putting it on screen.
  | { kind: "opportunity"; opportunityId: string }
  // Search for companies and put them on the discovery panel. `direction` is
  // Hank's steer; `append` keeps the list on screen and adds to it (absent
  // replaces it — a fresh search is normally a fresh list).
  | { kind: "find_companies"; direction?: string; append?: boolean }
  // Settle the discovery list the user has been marking up.
  | { kind: "commit_discovery"; underWay?: DiscoveryCommitUnderWay }
  // Search for open roles across companies and put what fits on the role
  // search's shortlist board. `direction` is what the user asked for, in their
  // words or Hank's summary of them.
  | { kind: "find_jobs"; direction: string; underWay?: JobSearchUnderWay }
  // Settle the role search's board: decide its roles, and add the companies
  // behind the ones the user picked to their watchlist.
  | { kind: "commit_job_search" }
  // The between-things chooser — or, when the profile is still too thin to
  // match against, Hank asking for what's missing. Named for Hank's tool.
  | { kind: "show_whats_next" }
  // Hank takes the next turn. Answering the user's own message carries no
  // `nudge`; anything else does — a synthetic opening instruction (never
  // persisted, parenthesized so he reads it as an instruction, not words to
  // echo), because there is no user row for him to answer. `underWay`: he was
  // partway through, and `since` is when he started (epoch ms).
  | {
      kind: "hank";
      nudge?: string;
      profileGaps?: ProfileGaps;
      underWay?: { since: number };
    };

// The profile gate's read of what's thin (weakest slots + probe questions), so
// Hank opens on the specifics instead of cold.
export type ProfileGaps = { missing: string[]; suggestedProbes: string[] };

// A company as the user knows it: the row and the name shown for it.
export type NamedCompany = { companyId: string; name: string };

// A name that matched more than one company, with the board each one has, for
// the user to pick between.
export type AmbiguousCompany = NamedCompany & {
  candidates: Array<{
    chosenUrl: string;
    canonicalName: string;
    shortDescription: string;
  }>;
};

// A discovery commit partway through its lookups. The list itself is settled by
// then, so nothing in the database still says which companies these are.
export type DiscoveryCommitUnderWay = {
  // On the watchlist, not looked up yet. `context` and `candidateUrl` are what
  // the search knew about each, which is what tells it from its namesakes.
  toLookUp: Array<
    NamedCompany & { slug: string; context?: string; candidateUrl?: string }
  >;
  added: NamedCompany[];
  ambiguous: AmbiguousCompany[];
  // The names the user unchecked.
  passed: string[];
};

// A role search partway through. `stage` is what it does next: search for more
// titles, read the roles it saved, or rank what survived.
export type JobSearchUnderWay = {
  jobSearchId: string;
  stage: "search" | "read" | "rank";
  searchedTitles: string[];
  // Titles still to search, and the places to search them in.
  pendingTitles: string[];
  locations: string[];
  // Keys of the postings already looked at, so no round repeats one.
  seenPostings: string[];
  rounds: number;
  // Postings read in full, and how many of them fit.
  reads: number;
  matched: number;
  // Postings that came back still open.
  found: number;
  searchFailed: boolean;
};

// A stretch of work that ended this message, so the chat loop files away what it
// revealed once the message is done.
export type Segment = "company" | "discovery" | "job_search";

// How every step of a message ends: by naming what runs next, or by leaving the
// user something to answer (no `next`). `ended` is a FACT about a write the step
// made, not routing — it never decides what runs; the chat loop reads it after
// the chain to run the wrap-up once. `stopped` means the user hit Stop. A step
// that ran out of time names ITSELF as `next`, with what's left to do.
export type StepOutcome = {
  next?: Entry;
  ended?: Segment;
  stopped?: true;
};

// What every step is handed: the ambient run, the session, and the one `say`
// it narrates through. A step's own inputs ride on its Entry.
export type StepArgs = RunContext & { sessionId: string; say: Say };
