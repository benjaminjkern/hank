// The chat transcript store: where a session lives, how it replays into the
// model's context, and how each turn is written back. Lifted out of
// agent/runtime/ — the runner drives a turn, it doesn't own the transcript.

export { getOrCreateActiveSession, endActiveSessions } from "./chatSession";
export { loadSessionMessages, replayedTranscriptChars } from "./loadTranscript";
export {
  describeToolCall,
  loadLongBlocksWithoutSummary,
  readSnippedText,
  saveSnipSummaries,
  snipUpToLatestMessage,
  type LongBlock,
  type LongBlockSource,
  type SnipSummary,
  type ToolCallRef,
} from "./snip";
export {
  hasChatBeyondReplay,
  searchTerms,
  searchTranscript,
  type SaidMessage,
} from "./searchTranscript";
export { serializeTranscript, type StoredMessage } from "./serializeTranscript";
export {
  appendUserMessage,
  appendAssistantMessage,
  appendPipelineActivity,
  appendRunError,
  appendToolResultMessage,
} from "./appendMessages";
export { recordTranscript } from "./recordTranscript";
export {
  deliverBackgroundNotes,
  deliverBackgroundNotesIfIdle,
} from "./deliverBackgroundNotes";
