import type { LlmModel } from "@/server/platform/llm/models";
import type { Reasoning } from "@/server/platform/llm/reasoning";

// The main chat agent's call parameters — model, cap, and how it reasons. The
// same three a `SubAgentDef` declares, and here for the same reason: these
// belong with the agent's DEFINITION, not with the runtime that executes a turn.
// (agent/runtime/ imports agent/hank/, never the reverse.)

// The model the main chat agent runs on.
//
// Audited against `deepseek-flash` on the persona harness (2026-12-21, seven
// personas, one conversation each per model): pro finished 6 of 7 without a
// halt and had 1 stalled turn; flash finished 4 of 7 and had 12. Flash's own
// calls cost under a quarter of pro's per turn, but it starts role searches
// nobody asked for, and the sub-agent work behind them leaves the whole
// conversation at a little over half pro's cost — about the same per
// conversation that worked. Flash's misses are judgement, not coherence: it
// searches across companies when the user named theirs, and it says it is
// opening something and ends the turn without calling the tool. Neither model
// restarted a conversation.
export const HANK_MODEL: LlmModel = "deepseek-v4-pro";

// Cap on assistant response tokens per turn, before the doubling DeepSeek's
// client applies (platform/llm/deepseek.ts). Sized for the turn that writes
// several long tool calls at once, which runs past 20k output tokens; a cap
// hit mid-tool-call loses the call. Must stay above the thinking budget below —
// the API requires max_tokens > budget_tokens, strictly.
export const HANK_MAX_TOKENS = 16384;

// Hank is the ONE agent that gets real extended thinking, because he's the one
// call that never forces a tool_choice — thinking is incompatible with forcing,
// which is what pushes every schema-emitting sub-agent onto a scratchpad
// instead. Enabled unconditionally, so it holds for both provider paths. On
// DeepSeek it also fixes the reasoning-leak: a reasoning model with thinking
// force-disabled dumped its reasoning into the visible chat text (2026-06-23).
// The deltas are never streamed to the client — the turn loop yields only
// text_delta — so the reasoning stays internal; the thinking blocks ride in
// final.content for the in-turn tool-loop continuation and are normalized on
// replay by loadSessionMessages.
export const HANK_REASONING: Reasoning = { mode: "thinking", budget: 2048 };
