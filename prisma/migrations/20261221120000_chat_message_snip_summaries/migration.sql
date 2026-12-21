-- The summary a long block replays as once it's snipped (agent/session/snip.ts),
-- keyed by the block's index in `content`. Additive; no backfill: the end of
-- every message writes the summaries its session's replay is missing, and a
-- session nobody sends to again is never replayed.
ALTER TABLE "ChatMessage" ADD COLUMN "snipSummaries" JSONB;
