// What an account agrees to before an invite-gated instance lets it use the
// server's API key. The text is THIS deployment's promise to its users, so
// whoever runs an instance for other people rewrites it to match what they
// actually do (see docs/self-hosting.md).
//
// Change the text and you must change the version: an acceptance is recorded
// against the version it was given for, and a mismatch asks again.
//
// Ordered by what a person would most want to know before agreeing: who sees
// their data first, the beta's rough edges last.
export const TERMS_VERSION = "2026-12-20";

export const TERMS_POINTS: readonly string[] = [
  "We read your conversations with Hank. That's how we make it better during the beta.",
  "Your résumé, profile and messages are stored on our server and processed by two AI providers, DeepSeek and Anthropic, to run Hank.",
  "You can delete your account and everything in it from Settings, at any time.",
  "It's free, up to a usage limit.",
  "It's early. Things will break, and they may change without much notice.",
];
