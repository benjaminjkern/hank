// What a role's canonical columns say once both sources are weighed: what the
// board returned, and what the enrich pass read off the posting's text
// (`Job.enrichedAttributes`).
//
//   - Pay, employment type and department are filled only where the board said
//     nothing. An inference never replaces what the board states.
//   - Location is the exception: a board value that doesn't state the work
//     arrangement gets it folded in, because a bare city ("Toronto, Canada")
//     reads as possibly-remote to everything downstream even when the posting
//     says on-site.
//
// Every write of board values onto a role that has been enriched goes through
// here — the enrichment itself and every re-scrape after it. The enrichment is
// cached for good, so a column a re-scrape blanks is never filled again.

import { asNonEmptyString, isRecord } from "@/shared/utils/guards";

import type { RoleAttrColumns } from "./roleAttrs";

export const WORK_ARRANGEMENTS = ["remote", "hybrid", "onsite"] as const;
export type WorkArrangement = (typeof WORK_ARRANGEMENTS)[number];

export type EnrichedRoleFacts = {
  comp: string | null;
  location: string | null;
  remote: WorkArrangement | null;
  employmentType: string | null;
  department: string | null;
};

// `Job.enrichedAttributes` as stored. Null for a role that hasn't been enriched.
export function parseEnrichedRoleFacts(
  enrichedAttributes: unknown,
): EnrichedRoleFacts | null {
  if (!isRecord(enrichedAttributes)) return null;
  return {
    comp: asNonEmptyString(enrichedAttributes.comp),
    location: asNonEmptyString(enrichedAttributes.location),
    remote:
      WORK_ARRANGEMENTS.find((a) => a === enrichedAttributes.remote) ?? null,
    employmentType: asNonEmptyString(enrichedAttributes.employmentType),
    department: asNonEmptyString(enrichedAttributes.department),
  };
}

export function fillRoleAttrs(
  scraped: RoleAttrColumns,
  facts: EnrichedRoleFacts | null,
): RoleAttrColumns {
  if (!facts) return scraped;
  return {
    locationAndArrangement: fillLocation(scraped.locationAndArrangement, facts),
    compensation: scraped.compensation || facts.comp,
    employmentType: scraped.employmentType || facts.employmentType,
    department: scraped.department || facts.department,
  };
}

function fillLocation(
  scraped: string | null,
  facts: EnrichedRoleFacts,
): string | null {
  const addsArrangement = facts.remote !== null && !conveysArrangement(scraped);
  if (scraped && !addsArrangement) return scraped;

  // The enrich prompt asks for place and arrangement in one string; when it
  // knew the arrangement but left it out, tag it without dropping the place.
  const location = facts.location ?? scraped;
  if (!location || !facts.remote || conveysArrangement(location)) {
    return location;
  }
  if (facts.remote === "remote") return `Remote · ${location}`;
  return `${location} · ${facts.remote === "hybrid" ? "Hybrid" : "On-site"}`;
}

function conveysArrangement(location: string | null): boolean {
  return (
    !!location &&
    /\bremote\b|\bhybrid\b|\bon-?site\b|\bin-office\b/i.test(location)
  );
}
