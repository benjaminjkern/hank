-- The stored half of the replay's snip line (agent/session/snip.ts): set when the
-- replayed history grows long, NULL until then. Additive; no backfill — a session
-- that never grew long has nothing to snip on size.
ALTER TABLE "ChatSession" ADD COLUMN "snippedUpToMessageId" TEXT;
