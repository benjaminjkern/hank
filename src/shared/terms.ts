// What an account agrees to before an invite-gated instance lets it use the
// server's API key. The text is THIS deployment's promise to its users, so
// whoever runs an instance for other people rewrites it to match what they
// actually do (see docs/self-hosting.md).
//
// Change the text and you must change the version: an acceptance is recorded
// against the version it was given for, and a mismatch asks again.
export const TERMS_VERSION = "2026-12-18";

export const TERMS_POINTS: readonly string[] = [
  "It's early. Things will break, and they may change without much notice.",
  "Trying it is free, up to a usage limit.",
  "What happens here is used to make Hank better. The person running it can read your conversations, and does. Your résumé and messages are stored on this server and processed by two AI providers, DeepSeek and Anthropic.",
  "You can ask for your data to be deleted at any time, and it will be.",
];
