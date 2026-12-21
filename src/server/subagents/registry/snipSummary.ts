import { describeToolCall, type LongBlockSource } from "@/server/agent/session";
import type { LlmModel } from "@/server/platform/llm/models";
import type { SubAgentDef } from "@/server/subagents/lib/types";
import { truncate } from "@/shared/utils/text";

// The short summary a long block of Hank's conversation (a job posting a tool
// read, the user's résumé, a page or log the user pasted) replays as once it's
// snipped (agent/session/snip.ts). Hank sees only this and an id he can fetch
// the full text with, so the summary has to let him tell what the text was,
// answer a simple follow-up from it, and know when he needs the full text.
// Driven by runWriteSnipSummaries (procedures/registry/writeSnipSummaries.ts),
// which picks the blocks and stores what comes back.

// Low-stakes summarizer, the same shape of call as compact_summary, which runs
// on Flash. Audited on Flash 2026-12-21 (scripts/regression/sub-agents/
// snip-summary.ts): 3 pass, 3 warn, nothing invented; the warns are details a
// 100-word note leaves out.
const MODEL: LlmModel = "deepseek-flash";
const MAX_TOKENS = 400;

// A posting or a pasted page is a few thousand words. This is room for a very
// long paste while keeping one call well inside the model's window.
const MAX_TEXT_CHARS = 120_000;

// A summary that runs past this has missed the point of being short.
const MAX_SUMMARY_CHARS = 1_200;

const SYSTEM = `You write the note that stands in for a long piece of text in an assistant's conversation once the text is cut to save space. The assistant, Hank, helps a user with their job search. From then on Hank sees only your note, plus an id he can use to fetch the full text, so the note has two jobs:
1. Let Hank tell, without fetching, what the text was and whether it holds what he needs right now.
2. Carry the few facts he's most likely to need again, so a simple follow-up doesn't need a fetch.

Write it like this:
- Open with what it is, specifically: "Job posting for Senior SRE at Stripe", "The user's résumé", "An error log from their build", "A LinkedIn job page the user pasted".
- Then the key specifics, as the text states them: names, titles, numbers, dates, locations, pay, requirements, decisions, outcomes. Never add anything the text doesn't say, and don't judge, rate or recommend.
- Never count, add up or estimate anything yourself: a number goes in only if the text states it. For a list, say what kinds of entries it has and name the ones that stand out, and give a total only if the text gives one. Don't call a share of it "most", "mostly" or "a few" either, since that's a count too.
- Then say briefly what else it covers, so Hank knows what fetching it would give him ("also lists benefits, the team's structure and three application questions").
- If the user wrote a request or question of their own around something they pasted, quote it word for word.
- Leave out boilerplate: site navigation, cookie and legal text, equal-opportunity statements, generic mission copy.

At most 100 words. One plain-text paragraph: no preamble, no markdown, no bullet points.`;

export type SnipSummaryInput = { text: string; source: LongBlockSource };

export const snipSummarySubAgent: SubAgentDef<SnipSummaryInput, string> = {
  name: "snip_summary",
  model: MODEL,
  maxTokens: MAX_TOKENS,
  reasoning: {
    mode: "none",
    why: "Condenses one text with nothing to weigh, and the output is prose, so a scratchpad can't apply. Thinking measured worse on compact_summary, the nearest call.",
  },
  system: SYSTEM,
  userContent: ({ text, source }) => {
    const origin =
      source.kind === "user"
        ? "This is a message the user sent in the chat."
        : `This is what ${describeToolCall(source.toolCall)} returned.`;
    return `${origin}\n\n<text>\n${truncate(text, MAX_TEXT_CHARS)}\n</text>`;
  },
  parse: (output) => {
    const summary = output.replace(/\s+/g, " ").trim();
    if (!summary) throw new Error("empty summary");
    return truncate(summary, MAX_SUMMARY_CHARS);
  },
};
