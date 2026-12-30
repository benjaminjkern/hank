-- Things the user asked to be brought back to on a date.

CREATE TABLE "Reminder" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "doneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "companyId" TEXT,
    "jobInteractionId" TEXT,
    "opportunityId" TEXT,

    CONSTRAINT "Reminder_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Reminder_userId_doneAt_dueAt_idx" ON "Reminder"("userId", "doneAt", "dueAt");

CREATE INDEX "Reminder_companyId_idx" ON "Reminder"("companyId");

CREATE INDEX "Reminder_jobInteractionId_idx" ON "Reminder"("jobInteractionId");

CREATE INDEX "Reminder_opportunityId_idx" ON "Reminder"("opportunityId");

ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_jobInteractionId_fkey" FOREIGN KEY ("jobInteractionId") REFERENCES "JobInteraction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Lead next steps that already happened but still carry their date, because
-- logging the call left it in place. Same rule logging one applies from here on
-- (nextStepIsSettled in entities/opportunities/logOpportunityEvent.ts): the call
-- or the reply is on the timeline, and the date is no later than a day after it.
UPDATE "Opportunity" o
SET "nextStepAt" = NULL
WHERE o."nextStepAt" <= NOW()
  AND EXISTS (
      SELECT 1 FROM "OpportunityEvent" e
      WHERE e."opportunityId" = o."id"
        AND e."type" IN ('CALL_HAPPENED', 'NEXT_STEP_RECEIVED')
        AND o."nextStepAt" <= e."occurredAt" + INTERVAL '24 hours'
  );
