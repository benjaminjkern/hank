// The bookkeeping writes the enrich chain makes against a Company /
// CompanyInteraction. Kept together because each is a detail of the chain
// rather than a step of it.

import { prisma } from "@/server/db/prisma";
import { companyStatusFields } from "@/server/entities/companies/companyStatusFields";
import {
  CompanyStatus,
  type CompanyBlockReason,
} from "@/server/generated/prisma/client";
import { nowDate } from "@/shared/utils/now";

// `huntingStartedAt` drives the "Scanning…" badge, so it brackets the whole
// chain rather than just the hunter — the logo pass is slow enough to look
// frozen without it. Stale (>2min) means the run crashed mid-flight.
export async function beginHunting(companyId: string): Promise<void> {
  try {
    await prisma.company.update({
      where: { id: companyId },
      data: { huntingStartedAt: nowDate() },
    });
  } catch {
    // Row may be gone; the chain reports not_found on its own read.
  }
}

export async function clearHunting(companyId: string): Promise<void> {
  try {
    await prisma.company.update({
      where: { id: companyId },
      data: { huntingStartedAt: null },
    });
  } catch {
    // The row is gone when the hunt merged it into another; non-fatal.
  }
}

// The hunt ended with no board to commit → BLOCKED (a technical set-aside),
// never CLOSED (a judgment the company won't work out). `blockReason` is what
// keeps "couldn't read it" apart from "there's nothing to read"; a revive
// re-hunts either way.
export async function markBlocked(args: {
  companyId: string;
  userId: string;
  blockReason: CompanyBlockReason;
  blockNote: string;
}): Promise<void> {
  // updateMany, because the user may not be following the company: a role
  // search looks up the companies behind its finds before any of them is on a
  // watchlist, and there is no row of theirs to set aside.
  await prisma.companyInteraction.updateMany({
    where: { userId: args.userId, companyId: args.companyId },
    // Full clear-on-transition — never hand-null just closeReason/closeNote, or a
    // prior pauseReason strands on a re-blocked stub.
    data: companyStatusFields({
      status: CompanyStatus.BLOCKED,
      blockReason: args.blockReason,
      blockNote: args.blockNote,
    }),
  });
}
