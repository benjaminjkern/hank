import Anthropic from "@anthropic-ai/sdk";

import type { LlmModel } from "./models";

// Everything specific to talking to Anthropic's own endpoint: the request
// normalization some Claude models need. The DeepSeek twin is deepseek.ts.
//
// Claude Sonnet 5.5 (per Anthropic's migration guide, 2026-11) rejects two
// request shapes the rest of the codebase sends:
//   - A forced tool_choice ("tool" / "any") is a 400. It goes out as "auto";
//     runSubAgent already nudges and retries a turn that answers without
//     emitting its output schema, the same path a DeepSeek flake takes.
//   - Leaving `thinking` unset no longer means "no thinking": the model thinks
//     adaptively by default, and that thinking spends a max_tokens sized for
//     none. Its off switch is `between_tools` ({type:"disabled"} is a 400). A
//     call site that sets `thinking` keeps it, but a manual budget
//     ({type:"enabled", budget_tokens}) is a 400 too, so a sub-agent declaring
//     `reasoning: {mode:"thinking"}` can't run on this model.
type RequestNormalization = {
  unforceToolChoice: boolean;
  thinkingOff?: { type: string };
};

const NORMALIZATIONS: Partial<Record<LlmModel, RequestNormalization>> = {
  "claude-sonnet-5-5": {
    unforceToolChoice: true,
    thinkingOff: { type: "between_tools" },
  },
};

export function createAnthropicClient(apiKey: string): Anthropic {
  return withRequestDefaults(new Anthropic({ apiKey }));
}

// Patched the same way as deepseek.ts, for the same reason: the SDK has no
// request-body hook, and every call site gets its client from this factory.
function withRequestDefaults(client: Anthropic): Anthropic {
  const messages = client.messages as unknown as {
    create: (body: Record<string, unknown>, options?: unknown) => unknown;
    stream: (body: Record<string, unknown>, options?: unknown) => unknown;
  };
  const create = messages.create.bind(messages);
  const stream = messages.stream.bind(messages);

  const applyDefaults = (body: Record<string, unknown>) => {
    const rules = NORMALIZATIONS[body.model as LlmModel];
    if (!rules) return body;
    const out: Record<string, unknown> = { ...body };
    if (rules.thinkingOff && out.thinking === undefined) {
      out.thinking = rules.thinkingOff;
    }
    const choice = out.tool_choice as { type?: string } | undefined;
    if (
      rules.unforceToolChoice &&
      (choice?.type === "tool" || choice?.type === "any")
    ) {
      out.tool_choice = { type: "auto" };
    }
    return out;
  };

  messages.create = (body, options) => create(applyDefaults(body), options);
  messages.stream = (body, options) => stream(applyDefaults(body), options);
  return client;
}
