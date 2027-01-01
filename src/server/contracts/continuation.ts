// What carries a piece of work from one run into the next when it doesn't fit
// in the time one run has (shared/runLimits.ts).
//
// The run that stands down says `continues` with one of these, the client posts
// it straight back, and the next run picks up from it. It is a string to the
// client, which neither reads nor keeps it. That is also why it is parsed here
// like any other request body: by the time it comes back, it's input.

import { z } from "zod";

import type { QueuedMessage } from "@/server/platform/agent/activeRuns";

import type { Entry, Segment } from "./entry";

// Where a run stood down: the step it had no time for (absent when only the
// filing at the end is left), and the stretches of work that ended before it.
export type UnfinishedRun = {
  next?: Entry;
  ended: Segment[];
};

export type Continuation = {
  unfinished: UnfinishedRun;
  // How many runs this work has already been carried on into, this one included.
  timesContinued: number;
  // Messages the user sent that the last run never got to. They wait on the
  // next one exactly as they waited on it.
  queued: QueuedMessage[];
};

const COMPANY = z.object({ companyId: z.string(), name: z.string() });

// One schema per kind, typed against the Entry it reads, so a new kind or a
// changed field fails to compile until it can be carried over.
const ENTRY_SCHEMAS: {
  [K in Entry["kind"]]: z.ZodType<Extract<Entry, { kind: K }>>;
} = {
  company_walkthrough: z.object({
    kind: z.literal("company_walkthrough"),
    companyId: z.string(),
    direction: z.string().optional(),
    continuation: z.literal(true).optional(),
    revive: z.literal(true).optional(),
  }),
  work_on_job: z.object({
    kind: z.literal("work_on_job"),
    jobId: z.string(),
    freshEntry: z.literal(true).optional(),
  }),
  opportunity: z.object({
    kind: z.literal("opportunity"),
    opportunityId: z.string(),
  }),
  find_companies: z.object({
    kind: z.literal("find_companies"),
    direction: z.string().optional(),
    append: z.boolean().optional(),
  }),
  commit_discovery: z.object({
    kind: z.literal("commit_discovery"),
    underWay: z
      .object({
        toLookUp: z.array(
          COMPANY.extend({
            slug: z.string(),
            context: z.string().optional(),
            candidateUrl: z.string().optional(),
          }),
        ),
        added: z.array(COMPANY),
        ambiguous: z.array(
          COMPANY.extend({
            candidates: z.array(
              z.object({
                chosenUrl: z.string(),
                canonicalName: z.string(),
                shortDescription: z.string(),
              }),
            ),
          }),
        ),
        passed: z.array(z.string()),
      })
      .optional(),
  }),
  find_jobs: z.object({
    kind: z.literal("find_jobs"),
    direction: z.string(),
    underWay: z
      .object({
        jobSearchId: z.string(),
        stage: z.enum(["search", "read", "rank"]),
        searchedTitles: z.array(z.string()),
        pendingTitles: z.array(z.string()),
        locations: z.array(z.string()),
        seenPostings: z.array(z.string()),
        rounds: z.number(),
        reads: z.number(),
        matched: z.number(),
        found: z.number(),
        searchFailed: z.boolean(),
      })
      .optional(),
  }),
  commit_job_search: z.object({ kind: z.literal("commit_job_search") }),
  show_whats_next: z.object({ kind: z.literal("show_whats_next") }),
  hank: z.object({
    kind: z.literal("hank"),
    nudge: z.string().optional(),
    profileGaps: z
      .object({
        missing: z.array(z.string()),
        suggestedProbes: z.array(z.string()),
      })
      .optional(),
    underWay: z.object({ since: z.number() }).optional(),
  }),
};

const CONTINUATION: z.ZodType<Continuation> = z.object({
  unfinished: z.object({
    next: z.union(Object.values(ENTRY_SCHEMAS)).optional(),
    ended: z.array(z.enum(["company", "discovery", "job_search"])),
  }),
  timesContinued: z.number().int().min(1),
  queued: z.array(
    z.object({
      messageId: z.string(),
      queueId: z.string(),
      text: z.string(),
      panelPath: z.string().optional(),
    }),
  ),
});

export function encodeContinuation(continuation: Continuation): string {
  return JSON.stringify(continuation);
}

// Null for anything that isn't one.
export function decodeContinuation(raw: string): Continuation | null {
  try {
    const parsed = CONTINUATION.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
