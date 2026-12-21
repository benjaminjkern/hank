-- find_jobs: a search for roles across companies, and the per-user rows it
-- puts on its board.

CREATE TABLE "JobSearch" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT,
    "direction" TEXT NOT NULL,
    "titles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "resultCount" INTEGER NOT NULL DEFAULT 0,
    "postingCount" INTEGER NOT NULL DEFAULT 0,
    "liveCount" INTEGER NOT NULL DEFAULT 0,
    "matchedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "JobSearch_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "JobSearch_userId_createdAt_idx" ON "JobSearch"("userId", "createdAt");

ALTER TABLE "JobSearch" ADD CONSTRAINT "JobSearch_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "JobInteraction" ADD COLUMN "jobSearchId" TEXT;

CREATE INDEX "JobInteraction_userId_jobSearchId_idx" ON "JobInteraction"("userId", "jobSearchId");

ALTER TABLE "JobInteraction" ADD CONSTRAINT "JobInteraction_jobSearchId_fkey" FOREIGN KEY ("jobSearchId") REFERENCES "JobSearch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
