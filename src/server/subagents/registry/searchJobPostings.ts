// Run a fixed list of web searches (prose sub-agent with hosted web search) —
// the only way this deployment reaches a search engine.
//
// The queries are written by code (procedures/registry/jobSearch/), not by the
// model: each one is `site:<job board> "<title>" <place>`, which is what turns a
// search engine into a finder of individual postings on boards a reader knows.
// Left to choose its own queries a model drifts to aggregators and listing
// pages that no reader can open. So the model's only job here is to relay.
//
// Its answer is ignored. The caller reads the URLs off the search's own result
// blocks (SubAgentOutputMeta.webSearchResults), so a URL the model misquotes or
// invents can't reach anything.

import type { LlmModel } from "@/server/platform/llm/models";
import type {
  SubAgentDef,
  WebSearchResult,
} from "@/server/subagents/lib/types";

import type Anthropic from "@anthropic-ai/sdk";

const MODEL: LlmModel = "deepseek-flash";
// The reply is one word; the room is for the search calls themselves.
const MAX_TOKENS = 1024;

// Queries one call relays. Several calls run side by side, so this is about how
// long one call takes, not how many searches a run makes.
export const QUERIES_PER_SEARCH_CALL = 5;

export type SearchJobPostingsInput = { queries: string[] };

const SYSTEM = `You run web searches for a program that reads the results itself. You are given a numbered list of search queries.

Run every query on the list with the web_search tool, one search per query, each exactly as written — same words, same quotes, same site: operator. Do not reword, merge, split, skip or add a query.

When every query has run, reply with the single word: done. Don't summarize or list results; nobody reads your reply.`;

export const searchJobPostingsSubAgent: SubAgentDef<
  SearchJobPostingsInput,
  string,
  WebSearchResult[]
> = {
  name: "search_job_postings",
  model: MODEL,
  maxTokens: MAX_TOKENS,
  reasoning: {
    mode: "none",
    why: "it relays queries it is handed; there is nothing to decide",
  },
  // A long run of searches can pause mid-turn, and each resume is a turn.
  maxTurns: 4,
  system: SYSTEM,
  userContent: (input) =>
    input.queries.map((q, i) => `${i + 1}. ${q}`).join("\n"),
  serverTools: [
    {
      type: "web_search_20250305",
      name: "web_search",
      max_uses: QUERIES_PER_SEARCH_CALL,
    } as unknown as Anthropic.ToolUnion,
  ],
  usageNotes: (input, turn) => `turn=${turn} queries=${input.queries.length}`,
  parse: (_reply, _input, meta) => meta.webSearchResults,
};
