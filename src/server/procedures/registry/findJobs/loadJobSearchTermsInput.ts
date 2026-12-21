import { listRecentSearches } from "@/server/entities/jobs/jobSearch";
import { readMemory } from "@/server/entities/memory/store";
import { readResumeBackground } from "@/server/entities/profile/resume";
import type { JobSearchTermsInput } from "@/server/subagents/registry/jobSearchTerms";

// Everything job_search_terms turns into titles and places. Called once per
// round that needs new titles, with what this run has already searched.
export async function loadJobSearchTermsInput(args: {
  userId: string;
  jobSearchId: string;
  direction: string;
  searchedTitles: string[];
}): Promise<JobSearchTermsInput> {
  const [profile, resume, recent] = await Promise.all([
    readMemory(args.userId, "profile.md"),
    readResumeBackground(args.userId),
    listRecentSearches(args.userId),
  ]);
  return {
    profile: profile ?? "",
    resume,
    direction: args.direction,
    searchedTitles: args.searchedTitles,
    // This search's own row is recent too; its titles are `searchedTitles`.
    recentSearches: recent
      .filter((r) => r.id !== args.jobSearchId)
      .map((r) => ({ direction: r.direction, titles: r.titles })),
  };
}
