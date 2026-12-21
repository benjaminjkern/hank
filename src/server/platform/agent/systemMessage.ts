import type Anthropic from "@anthropic-ai/sdk";

// A `role:"system"` message placed inside the messages array, for text the model
// reads but nobody in the conversation said. DeepSeek's endpoint keeps it where
// it's placed: the model reads it in that position, and the cached prefix runs
// right up to it (checked 2026-12-20, mid-array and trailing alike). The
// Anthropic SDK types only model user/assistant, hence the cast.
export function systemMessage(text: string): Anthropic.MessageParam {
  return {
    role: "system",
    content: [{ type: "text", text }],
  } as unknown as Anthropic.MessageParam;
}
