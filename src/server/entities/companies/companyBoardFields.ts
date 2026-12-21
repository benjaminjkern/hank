// The columns that describe WHICH board a company's roles are read from, as one
// set: every write of `Company.sourceUrl` spreads this, so the two columns
// derived from the URL can't be left describing the board it replaced.
//
//   - `greenhouseSlug` is derived from the URL, and null off Greenhouse.
//   - `boardReaderId` points at what was learned about ONE board: a plan that
//     reads it, or a verdict that nothing does. Carried to a different board, a
//     plan is run against a site it was never written for, and a verdict stops
//     the next sync from trying to read a board nobody has looked at. So the
//     link survives only when the reader was learned for the board being
//     written; otherwise it is cleared and the next read starts from nothing.

import { extractGreenhouseSlugFromBoardUrl } from "@/server/platform/scrape/ats";
import { boardMatchKey } from "@/server/platform/scrape/recipe/matchKey";

export function companyBoardFields(args: {
  // Canonical already (`canonicalBoardUrl`).
  sourceUrl: string;
  // `BoardReader.matchKey` of the reader the company points at now, read in the
  // same breath as the write. Null when it points at none.
  currentReaderMatchKey: string | null;
}): {
  sourceUrl: string;
  greenhouseSlug: string | null;
  boardReaderId?: null;
} {
  const readerIsForThisBoard =
    args.currentReaderMatchKey !== null &&
    args.currentReaderMatchKey === boardMatchKey(args.sourceUrl);
  return {
    sourceUrl: args.sourceUrl,
    greenhouseSlug: extractGreenhouseSlugFromBoardUrl(args.sourceUrl),
    ...(readerIsForThisBoard ? {} : { boardReaderId: null }),
  };
}
