// The global Company row behind each job board, created when no row holds that
// board yet. A board is the one identity a job search has for a company: every
// posting it reads came off a board, and `Company.sourceUrl` stores each board
// in one canonical form (canonicalBoardUrl), so the same board always finds the
// same row.
//
// Never matches by name. A new board whose name collides with an existing
// company gets a row of its own under a free slug: a wrong merge would file one
// employer's roles under another's, and nothing would ever separate them again,
// while a wrong split is two visible rows a person can merge.
//
// Writes no CompanyInteraction — a company found this way is not on anyone's
// watchlist until they commit a search that picked or held one of its roles.

import { slugCandidateAt } from "@/server/db/mintSlug";
import { prisma } from "@/server/db/prisma";
import { extractGreenhouseSlugFromBoardUrl } from "@/server/platform/scrape/ats";
import { fnv1a } from "@/shared/utils/hash";

import { companySlug } from "./companySlug";

export type BoardCompany = { id: string; slug: string; name: string };

// A walk this long means every slug near the name is taken; the board's own
// suffix below still makes a free one.
const MAX_SLUG_WALK = 50;

// Keyed by the board URL as given (canonical form expected). Boards whose row
// couldn't be created — a lost race twice over — are absent.
export async function findOrCreateCompaniesByBoard(
  boards: Array<{ boardUrl: string; name: string }>,
): Promise<Map<string, BoardCompany>> {
  const out = new Map<string, BoardCompany>();
  const unique = [
    ...new Map(boards.map((b) => [b.boardUrl.toLowerCase(), b])).values(),
  ];
  if (unique.length === 0) return out;

  await readExisting(unique, out);
  const missing = unique.filter((b) => !out.has(b.boardUrl));
  if (missing.length === 0) return out;

  // One read of every slug the walk could land on, then the walk in JS — the
  // unique index still arbitrates, and a slug lost to a race is retried below.
  const bases = missing.map((b) => companySlug(b.name) || "company");
  const candidates = bases.flatMap((base) =>
    Array.from({ length: MAX_SLUG_WALK }, (_, i) =>
      slugCandidateAt([base], base, i),
    ),
  );
  const takenRows = await prisma.company.findMany({
    where: { slug: { in: [...new Set(candidates)] } },
    select: { slug: true },
  });
  const taken = new Set(takenRows.map((r) => r.slug));
  const planned = missing.map((board, i) => {
    let slug = `${bases[i]}-${boardSuffix(board.boardUrl)}`;
    for (let n = 0; n < MAX_SLUG_WALK; n++) {
      const candidate = slugCandidateAt([bases[i]], bases[i], n);
      if (!taken.has(candidate)) {
        slug = candidate;
        break;
      }
    }
    taken.add(slug);
    return { board, slug };
  });

  await createRows(planned);
  await readExisting(missing, out);

  // A row skipped above lost its slug to a concurrent create. The board's own
  // suffix is as good as unique; one more attempt with it, then re-read.
  const stillMissing = planned.filter((p) => !out.has(p.board.boardUrl));
  if (stillMissing.length > 0) {
    await createRows(
      stillMissing.map((p) => ({
        board: p.board,
        slug: `${companySlug(p.board.name) || "company"}-${boardSuffix(p.board.boardUrl)}`,
      })),
    );
    await readExisting(
      stillMissing.map((p) => p.board),
      out,
    );
  }
  return out;
}

// Case-insensitive: a Workday site is spelled in either case by its own links.
async function readExisting(
  boards: Array<{ boardUrl: string }>,
  out: Map<string, BoardCompany>,
): Promise<void> {
  const rows = await prisma.company.findMany({
    where: {
      sourceUrl: { in: boards.map((b) => b.boardUrl), mode: "insensitive" },
    },
    select: { id: true, slug: true, name: true, sourceUrl: true },
  });
  const byLower = new Map(
    rows.flatMap((r) =>
      r.sourceUrl ? [[r.sourceUrl.toLowerCase(), r] as const] : [],
    ),
  );
  for (const b of boards) {
    const row = byLower.get(b.boardUrl.toLowerCase());
    if (row)
      out.set(b.boardUrl, { id: row.id, slug: row.slug, name: row.name });
  }
}

async function createRows(
  planned: Array<{ board: { boardUrl: string; name: string }; slug: string }>,
): Promise<void> {
  await prisma.company.createMany({
    data: planned.map(({ board, slug }) => ({
      name: board.name,
      slug,
      sourceUrl: board.boardUrl,
      greenhouseSlug: extractGreenhouseSlugFromBoardUrl(board.boardUrl),
    })),
    // A concurrent search may have created the same board, or taken the slug.
    skipDuplicates: true,
  });
}

// Six characters that differ between boards, for a slug no name can collide
// with.
function boardSuffix(boardUrl: string): string {
  return fnv1a(boardUrl.toLowerCase()).slice(0, 6);
}
