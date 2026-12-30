// A search finds a company as a board URL and the name printed on it. Before
// its roles are ranked, look up the companies behind them — who each one is in
// a line, their notes, their logo — so the ranker weighs the company along with
// the role and the board can lead each group with what the company does.
//
// Only the companies behind the roles about to be ranked (this search's
// survivors, and what earlier searches held): the roles the earlier passes
// ruled out never reach the ranker. It is the watchlist's own lookup
// (runEnrichCompanies) run early, so the commit finds a picked company already
// looked up. Nothing here puts a company on the watchlist.

import { prisma } from "@/server/db/prisma";
import {
  boardScopeWhere,
  shortlistPoolStatusWhere,
} from "@/server/entities/jobs/shortlistPool";
import type { RunContext } from "@/server/platform/runContext";
import { runEnrichCompanies } from "@/server/procedures/registry/enrichCompanies";
import { SEARCH_SCOPE } from "@/shared/shortlistBoardScope";
import { nowMs } from "@/shared/utils/now";

// A search's pool runs to a few dozen companies and each lookup is mostly
// waiting on a model, so more run at once here than in a watchlist add.
const LOOKUP_CONCURRENCY = 8;
// What the ranking and the board that follow need of the run's time. The
// lookup is cut off when this is all that's left, and the companies it didn't
// get to are ranked on their role alone.
const RANKING_BUDGET_MS = 45_000;

export type PoolCompany = {
  id: string;
  slug: string;
  name: string;
  sourceUrl: string | null;
};

// The companies in the search's ranking pool nobody has looked up yet.
export async function loadPoolCompaniesToLookUp(
  userId: string,
): Promise<PoolCompany[]> {
  return await prisma.company.findMany({
    where: {
      basicInfoHuntedAt: null,
      jobs: {
        some: {
          jobInteractions: {
            some: {
              userId,
              ...boardScopeWhere(SEARCH_SCOPE),
              ...shortlistPoolStatusWhere(),
            },
          },
        },
      },
    },
    select: { id: true, slug: true, name: true, sourceUrl: true },
  });
}

export async function lookUpPoolCompanies(
  args: RunContext & { sessionId: string },
  companies: PoolCompany[],
): Promise<void> {
  const timeLeft =
    args.deadlineAt === undefined
      ? null
      : args.deadlineAt - RANKING_BUDGET_MS - nowMs();
  if (timeLeft !== null && timeLeft <= 0) return;
  const cutoff = timeLeft === null ? null : AbortSignal.timeout(timeLeft);
  const signals = [args.signal, cutoff].filter(
    (s) => s !== null && s !== undefined,
  );

  await runEnrichCompanies({
    ...args,
    ...(signals.length > 0 ? { signal: AbortSignal.any(signals) } : {}),
    concurrency: LOOKUP_CONCURRENCY,
    companies: companies.map((c) => ({
      companyId: c.id,
      slug: c.slug,
      name: c.name,
      // The board the search read the posting off, so the lookup confirms a
      // board instead of hunting for one.
      ...(c.sourceUrl ? { candidateUrl: c.sourceUrl } : {}),
    })),
  });
}
