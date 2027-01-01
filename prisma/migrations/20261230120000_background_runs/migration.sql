-- Work that outlives the chat message that started it (docs/runtime.md →
-- Background work), and how far a role search got, so one picked up after a
-- restart carries on instead of starting over.

CREATE TYPE "BackgroundRunStatus" AS ENUM ('RUNNING', 'DONE', 'FAILED', 'STOPPED');

CREATE TABLE "BackgroundRun" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "label" TEXT NOT NULL,
    "progress" TEXT,
    "status" "BackgroundRunStatus" NOT NULL DEFAULT 'RUNNING',
    "runningKey" TEXT,
    "leaseUntil" TIMESTAMP(3) NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "runId" TEXT NOT NULL,
    "note" JSONB,
    "notedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "BackgroundRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BackgroundRun_runningKey_key" ON "BackgroundRun"("runningKey");

CREATE INDEX "BackgroundRun_userId_status_idx" ON "BackgroundRun"("userId", "status");

CREATE INDEX "BackgroundRun_status_leaseUntil_idx" ON "BackgroundRun"("status", "leaseUntil");

CREATE INDEX "BackgroundRun_sessionId_notedAt_idx" ON "BackgroundRun"("sessionId", "notedAt");

ALTER TABLE "BackgroundRun" ADD CONSTRAINT "BackgroundRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BackgroundRun" ADD CONSTRAINT "BackgroundRun_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ChatSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "JobSearch" ADD COLUMN "readCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "JobSearch" ADD COLUMN "roundCount" INTEGER NOT NULL DEFAULT 0;
