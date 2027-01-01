// The bounded worker pool over the per-company enrich — the SINGLE primitive
// behind the enrich_companies tool, the discovery commit and the disambiguation
// answer, the walkthrough's on-entry backfill, and the role search (the
// companies behind the roles it is about to rank, and any its commit adds that
// it hadn't reached).
//
// Reports one progress event per company as each starts and finishes, through
// the optional `onProgress` — the submission handlers render them; the tool and
// the walkthrough just take the result. One company's own enrich is
// enrichOne.ts.
//
// A batch can be longer than the run it's in, so near the end of one it stops
// starting companies, then cuts off the lookups still going, and returns
// everything it didn't finish as `notReached`. A lookup writes what it found
// only once it has it, so a cut one leaves its company as it was, to be looked
// up again.

import { timeLeftMs } from "@/server/platform/agent/timeLeft";
import { procedure } from "@/server/procedures/lib/procedure";

import { enrichOne } from "./enrichOne";

import type {
  CompanyEnrichResult,
  CompanyToEnrich,
  EnrichCompaniesArgs,
  EnrichCompaniesResult,
  EnrichProgressEvent,
} from "./types";

// Each company runs a multi-turn URL hunter plus a vision logo check, so we
// bound how many run at once — five in flight, the next starts as one finishes.
// There is no cap on how many a single call enriches: the user gets everything
// they asked for in one pass. The "keep it to ~20 at a time" guidance is
// advisory and lives in Hank's prompt (it's the user's tokens).
const ENRICH_CONCURRENCY = 5;

// With less than this left of the run, no more companies are started.
const LAST_START_MS = 90_000;
// With this left, the lookups still going are cut off: what the caller needs to
// finish up (the role search ranks its board after this).
const CUTOFF_MS = 45_000;

export const runEnrichCompanies = procedure(
  "enrich_companies",
  async (
    args: EnrichCompaniesArgs & {
      // Awaited by the worker that reports it, so a slow renderer holds that
      // worker rather than letting events pile up unseen.
      onProgress?: (event: EnrichProgressEvent) => Promise<void>;
    },
  ): Promise<EnrichCompaniesResult> => {
    const { companies } = args;
    const concurrency = args.concurrency ?? ENRICH_CONCURRENCY;
    const results: CompanyEnrichResult[] = [];
    const notReached: CompanyToEnrich[] = [];
    const cutoff = new AbortController();
    const signal = args.signal
      ? AbortSignal.any([args.signal, cutoff.signal])
      : cutoff.signal;
    const cutoffTimer =
      args.deadlineAt === undefined
        ? undefined
        : setTimeout(
            () => cutoff.abort(),
            Math.max(0, timeLeftMs(args) - CUTOFF_MS),
          );

    // Shared cursor — each worker pulls the next company until the list is
    // drained (or the user hits Stop).
    let nextIndex = 0;
    const worker = async () => {
      while (true) {
        if (args.signal?.aborted) break;
        if (timeLeftMs(args) < LAST_START_MS) break;
        const i = nextIndex++;
        if (i >= companies.length) break;
        const company = companies[i];
        // eslint-disable-next-line no-await-in-loop -- this worker's own progress line, said before its company starts
        await args.onProgress?.({
          type: "company_started",
          companyId: company.companyId,
          name: company.name,
        });
        // A per-company crash becomes a hunter_failed outcome — one bad company
        // never aborts the batch.
        // eslint-disable-next-line no-await-in-loop -- this await IS the concurrency limit: N workers draining a shared cursor is how the pool stays bounded
        const result = await enrichOne(company, { ...args, signal }).catch(
          (err): CompanyEnrichResult => ({
            companyId: company.companyId,
            name: company.name,
            outcome: {
              kind: "hunter_failed",
              error: err instanceof Error ? err.message : String(err),
            },
          }),
        );
        if (cutoff.signal.aborted && result.outcome.kind === "hunter_failed") {
          notReached.push(company);
          break;
        }
        results.push(result);
        // eslint-disable-next-line no-await-in-loop -- reports the company this worker just finished
        await args.onProgress?.({ type: "company_done", result });
      }
    };

    try {
      await Promise.all(
        Array.from({ length: Math.min(concurrency, companies.length) }, worker),
      );
    } finally {
      clearTimeout(cutoffTimer);
    }
    // A Stop ends the caller too, rather than handing it a short list to carry
    // on with. What was looked up is saved.
    args.signal?.throwIfAborted();
    notReached.push(...companies.slice(nextIndex));
    return { results, notReached };
  },
);
