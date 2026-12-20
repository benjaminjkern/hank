// Every model the app can run, and which provider serves it. This is a fact
// table about models — not a policy about which call uses which. That choice is
// declared by each call site (a sub-agent's own `MODEL` const, HANK_MODEL for
// the main agent) and is never remapped: the model a call site names is the
// model that runs.
//
// Consequences worth knowing:
//   - `LlmModel` is a closed union, so a typo'd id is a TYPE error, not a
//     request that quietly goes to the wrong endpoint with the wrong key.
//   - Adding a model means adding a row here. That's the point — an id with no
//     provider is unroutable.
//
// DeepSeek serves its models through an *Anthropic-compatible* Messages
// endpoint, so the same `@anthropic-ai/sdk` client talks to both (see
// deepseek.ts). It rejects image/document content blocks, which is why the two
// vision sub-agents (read_pdf, logo_verifier) name a Claude model.
//
// DeepSeek keeps a retired model's name working by quietly serving it with its
// successor, so a stale id here fails nothing — it just runs a model its audits
// never saw. `pnpm prices:check` fails when an id here is no longer one
// DeepSeek lists. Every model here needs a price in platform/runs/pricing.ts
// (a type error otherwise).

export type LlmProvider = "anthropic" | "deepseek";

export const MODELS = {
  // The product tiers. pro (V4 Pro) is the one Hank and the no-verification
  // sub-agents run; flash (V4.1 Flash, a newer generation) costs ~a third.
  "deepseek-v4-pro": "deepseek",
  "deepseek-flash": "deepseek",
  // Vision: PDF reading and logo verification send content blocks DeepSeek's
  // endpoint can't accept. Request shapes some of these reject are normalized
  // in anthropic.ts.
  "claude-sonnet-5-5": "anthropic",
  "claude-haiku-4-5": "anthropic",
} as const satisfies Record<string, LlmProvider>;

export type LlmModel = keyof typeof MODELS;
