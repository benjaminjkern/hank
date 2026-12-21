import Anthropic from "@anthropic-ai/sdk";

// Everything specific to talking to DeepSeek — the base URL and the request
// normalization its endpoint needs. Which models it serves is in models.ts; key
// resolution is in resolveClient.ts.
//
// Why the Anthropic SDK talks to DeepSeek at all: DeepSeek exposes an
// *Anthropic-compatible* endpoint that speaks the Messages dialect, so the same
// client works with only `baseURL` + key + model swapped. Verified against
// https://api-docs.deepseek.com/guides/anthropic_api (2026-12-18):
//   - text + thinking blocks: supported
//   - server_tool_use + web_search_tool_result (web search): supported
//   - image blocks: `deepseek-flash` only, in user messages and tool results
//     (jpeg/png/gif/webp). `deepseek-v4-pro` swaps one for the text
//     "[Unsupported Image]" and carries on, so an image must never reach it.
//   - document blocks: a base64 source is a hard 400 on every model, which is
//     why read_pdf names a Claude model, and no DeepSeek request may carry one —
//     Hank's replay drops them in agent/session/loadTranscript.ts.
//   - cache_control: silently ignored (DeepSeek auto-caches by prefix). Our
//     sub-agent cache markers therefore no-op — harmless, but see the
//     usage-tracking note in src/server/platform/runs/pricing.ts.

export const DEEPSEEK_ANTHROPIC_BASE_URL = "https://api.deepseek.com/anthropic";

// The SDK's own default, set explicitly. With no timeout on the client the SDK
// refuses a non-streaming request outright once `max_tokens` passes ~21k
// ("Streaming is required for operations that may take longer than 10
// minutes") — an estimate sized for Claude, applied to the cap rather than to
// what comes back. The doubling below puts any sub-agent that declares more
// than ~10k over that line before a byte is sent.
const REQUEST_TIMEOUT_MS = 10 * 60 * 1000;

export function createDeepseekClient(apiKey: string): Anthropic {
  return withRequestDefaults(
    new Anthropic({
      apiKey,
      baseURL: DEEPSEEK_ANTHROPIC_BASE_URL,
      timeout: REQUEST_TIMEOUT_MS,
    }),
  );
}

// DeepSeek v4-pro defaults to THINKING mode, and thinking mode rejects a forced
// `tool_choice` ("Thinking mode does not support this tool_choice", HTTP 400).
// Sub-agents force tool_choice (every transform forces its one output schema;
// runSubAgent forces its schema on the last turn), so for THOSE calls thinking
// must be off. We therefore DEFAULT thinking to disabled — but only when the
// call site hasn't already set it. The MAIN agent stream (runAgentTurn) sets
// `thinking: {type:"enabled", budget_tokens}` with NO forced tool_choice, so it
// opts in and we preserve that. This both gives the chat surface
// real reasoning and fixes the DeepSeek reasoning-leak (a reasoning model with
// thinking force-disabled dumped its reasoning into the visible text).
//
// Monkey-patching `messages` is deliberate: the SDK has no request-body hook,
// and every call site already goes through the client this factory returns, so
// patching here fixes them all at one point.
//
// Both entry points are patched, and the SDK's `stream` sends its request
// through `create` on this same object — so a streamed body arrives here twice.
// The marker is what keeps the defaults from being applied to it a second time;
// it rides the SDK's own copy of the body (a spread keeps symbol keys) and never
// reaches the wire (JSON drops them).
const DEFAULTS_APPLIED = Symbol("deepseekRequestDefaultsApplied");

function withRequestDefaults(client: Anthropic): Anthropic {
  const messages = client.messages as unknown as {
    create: (body: Record<string, unknown>, options?: unknown) => unknown;
    stream: (body: Record<string, unknown>, options?: unknown) => unknown;
  };
  const create = messages.create.bind(messages);
  const stream = messages.stream.bind(messages);

  const applyDefaults = (body: Record<string | symbol, unknown>) => {
    if (body[DEFAULTS_APPLIED] === true) return body;
    const out: Record<string | symbol, unknown> = {
      ...body,
      [DEFAULTS_APPLIED]: true,
      // Forced-schema sub-agents leave it unset → disabled; the main agent sets
      // enabled → kept.
      thinking: body.thinking ?? { type: "disabled" as const },
    };
    // v4-pro (non-thinking) emits larger tool payloads than Claude and truncates
    // against caps sized for Claude — observed: shortlist-jobs + application
    // drafting hit max_tokens mid-tool-call and returned nothing. Double the cap
    // (billed per ACTUAL output token, so a higher cap only costs more when the
    // model genuinely needs the room), bounded by v4-pro's 384k output ceiling.
    if (typeof out.max_tokens === "number") {
      out.max_tokens = Math.min(out.max_tokens * 2, 384_000);
    }
    return out;
  };

  messages.create = (body, options) => create(applyDefaults(body), options);
  messages.stream = (body, options) => stream(applyDefaults(body), options);
  return client;
}
