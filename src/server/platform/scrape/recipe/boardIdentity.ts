// Does this board actually belong to this company?
//
// The invariant a learned reader has to satisfy before it's stored, and the one
// thing that catches an AGGREGATOR — a site listing roles at many employers,
// where every structural check passes because the postings really do live on
// that host, under that path, with distinct URLs and real titles. A recipe
// built on one files other companies' jobs under yours and scrapes cleanly
// forever. (Observed: a company resolved to `worklatam.com/jobs` and returned
// roles at Next Level, Hype and Vice, and a dozen other employers.)
//
// A wired provider needs none of this — its board URL is the company's board by
// construction. This is only for boards we INFERRED, where nothing else has
// checked whose they are.
//
// The signal is that a real board says whose it is, in the host or the path:
//   careers.betches.com          → "betches"
//   liner.com/careers/jobs       → "liner"
//   jenniejohnson.com/company/the-female-quotient → "female", "quotient"
//   worklatam.com/jobs           → nothing. That's the tell.
//
// One company's page on a multi-tenant board says it somewhere else: the
// address is an account id, and the name is in the page's own title
// (`recruiting.paylocity.com/Recruiting/Jobs/All/{uuid}` titled "Downtown
// Seattle Association - Job Opportunities"). The title counts, held to a
// higher bar than the address because it is free text — see `titleNames`.
// Reading it takes a fetch, so this file stays pure and takes the title as an
// argument; verifyBoardIdentity.ts is the caller that goes and gets it.
//
// Postings on a recognized ATS are exempt: a company fronting Ashby or
// Greenhouse legitimately has its roles on a host that never mentions it.

import { detectAts } from "@/server/platform/scrape/ats";
import { urlHost } from "@/shared/utils/url";

// Generic words that identify no one. A company called "Media" or "Labs" would
// match half the internet, so they can't carry the identification on their own.
const GENERIC_TOKENS = new Set([
  "the",
  "inc",
  "llc",
  "ltd",
  "corp",
  "corporation",
  "company",
  "co",
  "group",
  "holdings",
  "media",
  "labs",
  "lab",
  "technologies",
  "technology",
  "tech",
  "systems",
  "software",
  "solutions",
  "services",
  "global",
  "international",
  "ventures",
  "studio",
  "studios",
  "digital",
  "agency",
  "partners",
  "team",
  "jobs",
  "careers",
  "hiring",
  "work",
  "talent",
]);

// Short fragments collide with anything ("ai" is in "worklatam"), so a token
// has to be substantial enough that its presence means something.
const MIN_TOKEN_CHARS = 4;
const MIN_ACRONYM_CHARS = 2;

export type BoardIdentityCheck = { ok: true } | { ok: false; reason: string };

export function boardIdentifiesCompany(args: {
  companyName: string;
  boardUrl: string;
  // A sample of the postings the reader produced. A posting on a recognized ATS
  // means the company fronts a real board, which identifies it well enough.
  sampleJobUrls?: string[];
  // What the board's own page is titled, when the caller has read it.
  pageTitle?: string;
}): BoardIdentityCheck {
  if ((args.sampleJobUrls ?? []).some((u) => detectAts(u))) return { ok: true };
  if (
    boardNamesCompany({
      companyName: args.companyName,
      boardUrl: args.boardUrl,
    })
  ) {
    return { ok: true };
  }
  if (args.pageTitle && titleNames(args.pageTitle, args.companyName)) {
    return { ok: true };
  }

  const tokens = identifyingTokens(args.companyName).join(", ");
  return {
    ok: false,
    reason: `the board at ${args.boardUrl} doesn't name ${args.companyName} anywhere in its host or path${args.pageTitle ? `, and its page is titled "${args.pageTitle}"` : ""} (looked for ${tokens}), which is what a shared job board or aggregator looks like — its postings would be other companies'`,
  };
}

// Does the page's title carry the company's whole name? EVERY substantial word
// of it, not any one: a title is free text, where a single word of a name turns
// up by coincidence ("Seattle Jobs" is not the Downtown Seattle Association's
// board) in a way it doesn't in a path someone chose as an address.
function titleNames(pageTitle: string, companyName: string): boolean {
  const words = identifyingTokens(companyName);
  if (words.length === 0) return false;
  const title = normalize(pageTitle);
  return words.every((w) => title.includes(w));
}

// Does the board say this company's name — in its address, or in the name it
// gives itself? The matching half of the check above, on its own for a caller
// that wants the signal without the verdict: a wired provider's board is some
// company's by construction, and the name is the only thing that hints WHICH.
export function boardNamesCompany(args: {
  companyName: string;
  boardUrl: string;
  // What the board calls itself, when its reader reports one.
  boardCompanyName?: string;
}): boolean {
  if (hostNamesCompany(args.boardUrl, args.companyName)) return true;

  const tokens = identifyingTokens(args.companyName);
  // Nothing usable to match on — a company named entirely from generic words.
  // Saying no here would fail it forever on a technicality it can't fix.
  if (tokens.length === 0) return true;

  const haystack = normalize(`${args.boardUrl} ${args.boardCompanyName ?? ""}`);
  return tokens.some((t) => haystack.includes(t));
}

function identifyingTokens(companyName: string): string[] {
  return normalizeWords(companyName).filter(
    (w) => w.length >= MIN_TOKEN_CHARS && !GENERIC_TOKENS.has(w),
  );
}

// Is this URL on the company's OWN host — one it shares with no other employer?
// A stricter question than the one above, because the answer waives a check:
// on a host that is the company's alone there are no neighbours' postings to
// pick up, so nothing on it needs scoping to a path.
//
//   careers.agratas.com                  Agratas               yes
//   careers-jobyaviation.icims.com       Joby Aviation         yes
//   jobs.ea.com                          Electronic Arts (EA)  yes — "ea"
//   jobs.madrona.com/companies/fixie-ai  Fixie AI              no
//   metacareers.com                      Meta Reality Labs     no — "reality"
//
// EVERY substantial word of the name has to be in the host, so a sub-brand on
// its parent's site doesn't claim the whole site. A short word (an acronym)
// collides with anything as a substring, so it only counts as a whole label.
export function hostNamesCompany(url: string, companyName: string): boolean {
  const host = urlHost(url)?.toLowerCase();
  if (!host) return false;
  // The last label is a TLD, which names no one (`.ai`, `.io`, `.co`).
  const labels = host.split(".").slice(0, -1);
  const words = normalizeWords(companyName).filter(
    (w) => !GENERIC_TOKENS.has(w),
  );

  const substantial = words.filter((w) => w.length >= MIN_TOKEN_CHARS);
  const squashed = labels.join("").replace(/[^a-z0-9]/g, "");
  if (
    substantial.length > 0 &&
    substantial.every((w) => squashed.includes(w))
  ) {
    return true;
  }
  return words.some(
    (w) =>
      w.length >= MIN_ACRONYM_CHARS &&
      w.length < MIN_TOKEN_CHARS &&
      labels.includes(w),
  );
}

function normalizeWords(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

// Strip everything a URL uses as punctuation so a hyphenated slug
// (`/the-female-quotient`) still contains the plain token (`quotient`).
function normalize(url: string): string {
  return url.toLowerCase().replace(/[^a-z0-9]/g, "");
}
