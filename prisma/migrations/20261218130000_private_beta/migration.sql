-- Private beta: a per-account cap on server-key spend, a terms acceptance
-- record, hand-sent email stamps, and a place for feedback to land.
ALTER TABLE "User"
  ADD COLUMN "serverKeyGrantedAt"   TIMESTAMP(3),
  ADD COLUMN "serverKeyBudgetUsd"   DOUBLE PRECISION,
  ADD COLUMN "termsAcceptedAt"      TIMESTAMP(3),
  ADD COLUMN "termsAcceptedVersion" TEXT,
  ADD COLUMN "inviteEmailedAt"      TIMESTAMP(3),
  ADD COLUMN "followUpEmailedAt"    TIMESTAMP(3);

-- Accounts granted before the grant time was recorded: the request time, or the
-- signup time, is the closest thing on the row. It has to be non-null, because
-- a NULL here is what marks a grant as an account's first — and a first grant
-- is what sets a budget. These accounts keep "serverKeyBudgetUsd" NULL: no cap.
UPDATE "User"
SET "serverKeyGrantedAt" = COALESCE("accessRequestedAt", "createdAt")
WHERE "canUseServerKey";

CREATE TYPE "FeedbackSource" AS ENUM ('TOP_BAR', 'BUDGET_SPENT');

CREATE TABLE "Feedback" (
  "id"        TEXT NOT NULL,
  "userId"    TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "body"      TEXT NOT NULL,
  "source"    "FeedbackSource" NOT NULL,
  CONSTRAINT "Feedback_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Feedback_createdAt_idx" ON "Feedback"("createdAt");
CREATE INDEX "Feedback_userId_createdAt_idx" ON "Feedback"("userId", "createdAt");

ALTER TABLE "Feedback"
  ADD CONSTRAINT "Feedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
