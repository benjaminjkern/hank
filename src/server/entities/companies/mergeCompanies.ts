// Fold one Company row into another that turned out to be the same company:
// everything filed under `fromCompanyId` moves to `intoCompanyId`, then the
// emptied row is deleted. Nothing a user did is lost with it — their roles and
// every decision on them, the activity feed, contacts, reminders and notes all
// carry over.
//
// A watchlist entry is the one thing two rows can both hold for one user. A
// user already watching the surviving company keeps that entry exactly as it
// is, the same as adding a name that is already on their list; anyone else's
// entry moves across with the status it had.

import { prisma } from "@/server/db/prisma";
import { moveMemoryNotes } from "@/server/entities/memory/store";

export type CompanyMerge = {
  // Watchers whose entry moved to the surviving company.
  movedUserIds: string[];
  // Watchers who were already on the surviving company. That entry is
  // untouched, and the one they held on the merged row went with it.
  keptUserIds: string[];
};

// Null when either row is gone — a concurrent merge or removal got there first.
export async function mergeCompanies(args: {
  fromCompanyId: string;
  intoCompanyId: string;
}): Promise<CompanyMerge | null> {
  const { fromCompanyId, intoCompanyId } = args;
  if (fromCompanyId === intoCompanyId) {
    throw new Error("mergeCompanies: a company cannot be merged into itself");
  }
  return await prisma.$transaction(async (tx) => {
    const companies = await tx.company.findMany({
      where: { id: { in: [fromCompanyId, intoCompanyId] } },
      select: { id: true, slug: true },
    });
    const from = companies.find((company) => company.id === fromCompanyId);
    const into = companies.find((company) => company.id === intoCompanyId);
    if (!from || !into) return null;

    const entries = await tx.companyInteraction.findMany({
      where: { companyId: { in: [fromCompanyId, intoCompanyId] } },
      select: { userId: true, companyId: true },
    });
    const alreadyWatching = new Set(
      entries
        .filter((entry) => entry.companyId === intoCompanyId)
        .map((entry) => entry.userId),
    );
    const watchers = entries
      .filter((entry) => entry.companyId === fromCompanyId)
      .map((entry) => entry.userId);
    const movedUserIds = watchers.filter((id) => !alreadyWatching.has(id));
    const keptUserIds = watchers.filter((id) => alreadyWatching.has(id));

    const underFrom = { where: { companyId: fromCompanyId } };
    const toInto = { data: { companyId: intoCompanyId } };
    await tx.companyInteraction.updateMany({
      where: { companyId: fromCompanyId, userId: { in: movedUserIds } },
      ...toInto,
    });
    // A Job is keyed by its own posting URL, so a move can't collide with a
    // role the surviving company already has; each user's JobInteractions and
    // their events hang off the Job and travel with it.
    await tx.job.updateMany({ ...underFrom, ...toInto });
    await tx.companyEvent.updateMany({ ...underFrom, ...toInto });
    await tx.contact.updateMany({ ...underFrom, ...toInto });
    await tx.reminder.updateMany({ ...underFrom, ...toInto });
    await moveMemoryNotes(tx, {
      fromPath: `companies/${from.slug}.md`,
      intoPath: `companies/${into.slug}.md`,
      link: { companyId: intoCompanyId },
    });
    // All that is still on the row is the entries of `keptUserIds`, which the
    // delete cascades away.
    await tx.company.delete({ where: { id: fromCompanyId } });
    return { movedUserIds, keptUserIds };
  });
}
