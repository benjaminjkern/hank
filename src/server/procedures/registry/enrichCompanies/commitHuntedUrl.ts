// Commit a verified board URL onto the Company row — the ONE place a hunted URL
// lands, whether it came from the hunter or from a user's disambiguation pick.
//
// Two @unique columns make this more than an update, and skipping either throws
// a raw Prisma error at the user:
//   - `Company.slug`: adopting a canonical slug another company already holds
//     collides. Keeping the current slug is harmless, so that's the fallback.
//   - `Company.sourceUrl`: a board has one Company row, so a board another row
//     already holds cannot be written onto this one. The two rows are the same
//     company, and this one is merged into the holder (mergeCompanies) — which
//     is also how two users end up sharing one Company's scraped jobs.
//
// Returns the company the caller should carry on with: after a merge that is a
// DIFFERENT id than the one passed in.

import { prisma } from "@/server/db/prisma";
import { companyBoardFields } from "@/server/entities/companies/companyBoardFields";
import { mergeCompanies } from "@/server/entities/companies/mergeCompanies";
import { slugify } from "@/server/entities/memory/paths";
import { appendMemory } from "@/server/entities/memory/store";
import { canonicalBoardUrl } from "@/server/platform/scrape";
import { nowDate } from "@/shared/utils/now";

export type CommittedCompany = {
  companyId: string;
  slug: string;
  sourceUrl: string;
  canonicalName: string;
  logoUrl: string | null;
  logoVerifiedAt: Date | null;
  // Set when the row passed in was merged into the one that already held the
  // board. `alreadyOnWatchlist` says the user was watching that company before
  // the merge; their entry there is as they left it.
  mergedIntoExisting: { alreadyOnWatchlist: boolean } | null;
};

export async function commitHuntedUrl(args: {
  userId: string;
  companyId: string;
  currentSlug: string;
  found: {
    canonicalName: string;
    sourceUrl: string;
    shortDescription: string;
    longNotes?: string | null;
  };
}): Promise<CommittedCompany> {
  const { userId, companyId, currentSlug, found } = args;
  const sourceUrl = canonicalBoardUrl(found.sourceUrl);

  // Case-insensitive: a Workday site is spelled in either case by its own links.
  const existingWithUrl = await prisma.company.findFirst({
    where: {
      sourceUrl: { equals: sourceUrl, mode: "insensitive" },
      id: { not: companyId },
    },
    select: {
      id: true,
      slug: true,
      name: true,
      logoUrl: true,
      logoVerifiedAt: true,
    },
  });
  if (existingWithUrl) {
    const merge = await mergeCompanies({
      fromCompanyId: companyId,
      intoCompanyId: existingWithUrl.id,
    });
    if (!merge) {
      throw new Error(
        `the company changed while its board was being saved (${found.canonicalName})`,
      );
    }
    // No memory append here: the surviving row was hunted on its own way in and
    // already carries its notes. Writing this hunt's copy would duplicate them.
    return {
      companyId: existingWithUrl.id,
      slug: existingWithUrl.slug,
      sourceUrl,
      canonicalName: existingWithUrl.name,
      logoUrl: existingWithUrl.logoUrl,
      logoVerifiedAt: existingWithUrl.logoVerifiedAt,
      mergedIntoExisting: {
        alreadyOnWatchlist: merge.keptUserIds.includes(userId),
      },
    };
  }

  const candidateSlug = slugify(found.canonicalName) || currentSlug;
  const [collision, current] = await Promise.all([
    candidateSlug !== currentSlug
      ? prisma.company.findFirst({
          where: { slug: candidateSlug, id: { not: companyId } },
          select: { id: true },
        })
      : null,
    // Read here, not passed in: proving the board reads may have just learned
    // a reader for it.
    prisma.company.findUnique({
      where: { id: companyId },
      select: { boardReader: { select: { matchKey: true } } },
    }),
  ]);
  const nextSlug = collision ? currentSlug : candidateSlug;

  const updated = await prisma.company.update({
    where: { id: companyId },
    data: {
      ...companyBoardFields({
        sourceUrl,
        currentReaderMatchKey: current?.boardReader?.matchKey ?? null,
      }),
      name: found.canonicalName,
      slug: nextSlug,
      description: found.shortDescription,
      basicInfoHuntedAt: nowDate(),
    },
    select: { logoUrl: true, logoVerifiedAt: true },
  });

  if (found.longNotes && found.longNotes.length > 0) {
    try {
      await appendMemory(userId, `companies/${nextSlug}.md`, found.longNotes);
    } catch (err) {
      console.warn(`[commitHuntedUrl] memory append failed:`, err);
    }
  }

  return {
    companyId,
    slug: nextSlug,
    sourceUrl,
    canonicalName: found.canonicalName,
    logoUrl: updated.logoUrl,
    logoVerifiedAt: updated.logoVerifiedAt,
    mergedIntoExisting: null,
  };
}
