// What to search the job boards for (transform sub-agent, user-dependent): the
// user's profile and what they just asked for → the job titles employers post
// that role under, and where.
//
// The caller turns these into `site:` queries on the boards the readers know
// (procedures/registry/jobSearch/), so a title here is matched against posting
// titles by a search engine. That is the whole reason this is a model call
// rather than a copy of the user's words: "something in security, entry level"
// is not a title anyone posts, and "SOC Analyst" / "Security Analyst" /
// "Cybersecurity Analyst" are three titles for one job.
//
// Reads nothing and writes nothing.

import type { LlmModel } from "@/server/platform/llm/models";
import type {
  SubAgentDef,
  SubAgentOutputSchema,
} from "@/server/subagents/lib/types";

// Not yet audited; flash because this is vocabulary, not a fit judgement.
const MODEL: LlmModel = "deepseek-flash";
const MAX_TOKENS = 1024;

export const MAX_SEARCH_TITLES = 6;
export const MAX_SEARCH_LOCATIONS = 3;

export type JobSearchTermsInput = {
  profile: string;
  resume: string;
  // What the user asked for, in their words or Hank's summary of them. Wins over
  // the profile where they disagree: it is the newer instruction.
  direction: string;
  // Titles this search already ran. Never repeated: the next round looks
  // further out.
  searchedTitles: string[];
  // The user's recent searches, newest first. Context, not a ban: the same ask
  // again wants new titles, a changed one (a new place, another level) may
  // reuse them.
  recentSearches: Array<{ direction: string; titles: string[] }>;
};

export type JobSearchTermsOutput = {
  titles: string[];
  // Empty when the user would work anywhere: the queries then name no place.
  locations: string[];
};

const COMMIT_SEARCH_TERMS_SCHEMA: SubAgentOutputSchema = {
  name: "commit_search_terms",
  description:
    "Emit the job titles to search for and the places to search in. A search engine matches each title against posting titles on company job boards, so write titles the way employers post them.",
  inputSchema: {
    type: "object",
    properties: {
      titles: {
        type: "array",
        items: { type: "string" },
        description: `Up to ${MAX_SEARCH_TITLES} job titles, most likely to match first. Each is a title as it appears on a posting ("Security Analyst", "SOC Analyst", "Senior Data Engineer") — 1 to 5 words, no quotes, no OR/AND, no seniority range ("Junior/Mid"), no company names. Put a level word in only when the level is part of what they want ("Senior …", "Staff …", "Intern"). Different titles for the same job are the point: employers name one role several ways, and each name finds postings the others miss.`,
      },
      locations: {
        type: "array",
        items: { type: "string" },
        description: `Up to ${MAX_SEARCH_LOCATIONS} places, each as a posting writes it: a city ("New York", "London"), a region or country ("Remote US", "Germany"), or "Remote". Empty when they would work anywhere. Leave out a place they only tolerate.`,
      },
    },
    required: ["titles", "locations"],
  },
};

const SYSTEM = `You choose what to search job boards for. Someone wants open roles; you turn what they asked for, and what their profile says about them, into the job titles employers would post that role under and the places to look.

A search engine runs each title as an exact phrase against postings on company job boards. So:
- A title is something an employer would print at the top of a posting. "Data Analyst" finds postings; "analytics, maybe BI" finds nothing.
- One role goes by several titles, and each one finds postings the others miss. Cover the common names for what they want, most common first.
- Stay inside what they asked for. A neighbouring role they never mentioned is not a synonym: "Product Designer" is not a second name for "Software Engineer".
- What they just asked for beats their profile where the two disagree. Use the profile for what the ask leaves open: level, field, location.
- When the ask names a level ("entry level", "senior", "intern"), carry it into the titles the way postings write it.

Places come from what they said they can work: a city, a country, "Remote". Write each the way a posting does. No places at all means anywhere.

Titles this search already ran are listed when there are any. Never repeat one; look one step further out — other names for the same work, or the adjacent level if the ask allows it.

Their recent searches are listed too. If they are asking for the same thing again, they want more than those found: treat those titles like this search's own. If the ask changed — a new place, another level, a different field — reuse whichever of those titles still fit.`;

function renderUserContent(input: JobSearchTermsInput): string {
  const sections = [
    "# What they asked for",
    input.direction.trim(),
    "",
    "# Their profile (profile.md)",
    input.profile.trim() || "(no profile yet)",
    "",
    "# Their background",
    input.resume.trim() || "(no background on file)",
  ];
  if (input.recentSearches.length > 0) {
    sections.push(
      "",
      "# Their recent searches (newest first)",
      ...input.recentSearches.map(
        (r) => `- "${r.direction.trim()}": ${r.titles.join(", ")}`,
      ),
    );
  }
  if (input.searchedTitles.length > 0) {
    sections.push(
      "",
      "# Titles this search already ran",
      ...input.searchedTitles.map((t) => `- ${t}`),
    );
  }
  sections.push("", "Call commit_search_terms.");
  return sections.join("\n");
}

// Search terms are spliced into a query string, so anything that would change
// the query's meaning comes out.
function cleanTerm(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(/["“”]/g, "")
    .replace(/\b(?:OR|AND)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 0 && cleaned.length <= 60 ? cleaned : null;
}

function cleanList(values: unknown, cap: number, exclude: string[]): string[] {
  const seen = new Set(exclude.map((t) => t.toLowerCase()));
  const out: string[] = [];
  for (const value of Array.isArray(values) ? values : []) {
    const term = cleanTerm(value);
    if (!term || seen.has(term.toLowerCase())) continue;
    seen.add(term.toLowerCase());
    out.push(term);
    if (out.length === cap) break;
  }
  return out;
}

type SearchTermsEmission = { titles?: unknown; locations?: unknown };

export const jobSearchTermsSubAgent: SubAgentDef<
  JobSearchTermsInput,
  SearchTermsEmission,
  JobSearchTermsOutput
> = {
  name: "job_search_terms",
  model: MODEL,
  maxTokens: MAX_TOKENS,
  reasoning: {
    mode: "scratchpad",
    guidance:
      "Say in one line what role they want and at what level, citing whether that came from their ask or their profile. List the names employers post that role under, most common first, and strike any that is really a different job. Then say where they can work, from what they wrote; 'anywhere' if they gave no constraint.",
  },
  system: SYSTEM,
  userContent: renderUserContent,
  outputSchema: COMMIT_SEARCH_TERMS_SCHEMA,
  parse(out, input) {
    const titles = cleanList(
      out.titles,
      MAX_SEARCH_TITLES,
      input.searchedTitles,
    );
    if (titles.length === 0) throw new Error("no usable job titles");
    return {
      titles,
      locations: cleanList(out.locations, MAX_SEARCH_LOCATIONS, []),
    };
  },
};
