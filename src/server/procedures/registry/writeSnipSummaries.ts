// Writes the summaries snipped blocks replay as (agent/session/snip.ts): every
// long block in the session's replay that doesn't have one yet gets a short
// summary from snipSummarySubAgent, stored on its row.
//
// runChat starts it at the end of every message, after the reply, and doesn't
// wait for it — unless it's about to snip, when the blocks it's snipping need
// their summaries first. It covers the whole replay rather than just the run that
// ended, so a block a stopped run, a failed call or a restart left without one
// is caught up at the next message.

import {
  loadLongBlocksWithoutSummary,
  saveSnipSummaries,
  type SnipSummary,
} from "@/server/agent/session";
import type { RunContext } from "@/server/platform/runContext";
import { procedure } from "@/server/procedures/lib/procedure";
import { runSubAgent } from "@/server/subagents/lib/runSubAgent";
import { snipSummarySubAgent } from "@/server/subagents/registry/snipSummary";
import { chunk } from "@/shared/utils/array";

// Summaries written at once. A message usually leaves one or two; a session
// that has never been summarized can have dozens.
const CONCURRENCY = 4;

type WriteSnipSummariesArgs = RunContext & { sessionId: string };

// The pass under way for each session. A new one waits for it, then looks again
// at what's missing, so no block is summarized twice, and a caller that awaits
// its pass knows every block up to now has been tried.
const passes = new Map<string, Promise<number>>();

// How many summaries were written. Never throws: a block whose summary fails
// keeps its fallback stub and is tried again at the next message.
export const runWriteSnipSummaries = procedure(
  "write_snip_summaries",
  (args: WriteSnipSummariesArgs): Promise<number> => {
    const pass = (passes.get(args.sessionId) ?? Promise.resolve(0)).then(() =>
      writeMissing(args),
    );
    passes.set(args.sessionId, pass);
    void pass.then(() => {
      if (passes.get(args.sessionId) === pass) passes.delete(args.sessionId);
    });
    return pass;
  },
  { summarize: (written) => `${written} written` },
);

async function writeMissing(args: WriteSnipSummariesArgs): Promise<number> {
  try {
    const blocks = await loadLongBlocksWithoutSummary(args.sessionId);
    const written: SnipSummary[] = [];
    for (const batch of chunk(blocks, CONCURRENCY)) {
      // eslint-disable-next-line no-await-in-loop -- a bounded worker pool: CONCURRENCY calls at a time
      const results = await Promise.all(
        batch.map((block) =>
          runSubAgent(
            snipSummarySubAgent,
            { text: block.text, source: block.source },
            args,
          ),
        ),
      );
      results.forEach((r, i) => {
        if (!r.ok) return;
        written.push({
          messageId: batch[i].messageId,
          blockIndex: batch[i].blockIndex,
          summary: r.output,
        });
      });
    }
    await saveSnipSummaries(written);
    return written.length;
  } catch (err) {
    console.error("[writeSnipSummaries] pass failed", err);
    return 0;
  }
}
