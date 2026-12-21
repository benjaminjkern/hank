// Domain core for editing a watchlisted Company's table fields. Shared behind the
// update_company tool: owns the slug re-derivation on a name change, what a URL
// change does to the columns derived from it (companyBoardFields), the field
// diff, and the write. Works purely in ids — the agent's company slug → id
// translation is the tool's job.

import { prisma } from "@/server/db/prisma";
import { canonicalBoardUrl } from "@/server/platform/scrape";

import { companyBoardFields } from "./companyBoardFields";
import { companySlug } from "./companySlug";

export type UpdateCompanyFieldsPatch = {
  url?: string;
  name?: string;
  logoUrl?: string | null;
  description?: string | null;
};

export type UpdateCompanyFieldsResult =
  { ok: true; finalName: string } | { ok: false; reason: "not_found" };

export async function updateCompanyFields(args: {
  companyId: string;
  patch: UpdateCompanyFieldsPatch;
}): Promise<UpdateCompanyFieldsResult> {
  const { companyId, patch } = args;

  const existing = await prisma.company.findUnique({
    where: { id: companyId },
    select: {
      name: true,
      slug: true,
      boardReader: { select: { matchKey: true } },
    },
  });
  if (!existing) return { ok: false, reason: "not_found" };

  const finalName = patch.name ?? existing.name;
  // Only re-derive slug if the name actually changed — memory notes are keyed by
  // slug, so be deliberate about changing it.
  const nextSlug =
    patch.name && patch.name !== existing.name
      ? companySlug(finalName) || existing.slug
      : existing.slug;

  await prisma.company.update({
    where: { id: companyId },
    data: {
      ...(patch.url !== undefined
        ? companyBoardFields({
            sourceUrl: canonicalBoardUrl(patch.url),
            currentReaderMatchKey: existing.boardReader?.matchKey ?? null,
          })
        : {}),
      ...(patch.name !== undefined ? { name: finalName, slug: nextSlug } : {}),
      ...(patch.logoUrl !== undefined ? { logoUrl: patch.logoUrl } : {}),
      ...(patch.description !== undefined
        ? { description: patch.description }
        : {}),
    },
  });
  return { ok: true, finalName };
}
