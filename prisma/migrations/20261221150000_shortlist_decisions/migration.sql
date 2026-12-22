-- What each settled shortlist board decided, role by role: Hank's proposal
-- beside the mark the commit went by. The commit clears both off the
-- JobInteraction (and a picked or passed role's search marker with them), so
-- nothing else says how a proposal fared or which board a pick came off.

CREATE TABLE "ShortlistDecision" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "jobInteractionId" TEXT NOT NULL,
    "jobSearchId" TEXT,
    "agentVerdict" "ProposedVerdict",
    "eliminatedBy" "EliminatedBy",
    "verdict" "ProposedVerdict" NOT NULL,
    "decidedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShortlistDecision_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ShortlistDecision_userId_decidedAt_idx" ON "ShortlistDecision"("userId", "decidedAt");

CREATE INDEX "ShortlistDecision_jobInteractionId_idx" ON "ShortlistDecision"("jobInteractionId");

CREATE INDEX "ShortlistDecision_jobSearchId_idx" ON "ShortlistDecision"("jobSearchId");

ALTER TABLE "ShortlistDecision" ADD CONSTRAINT "ShortlistDecision_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ShortlistDecision" ADD CONSTRAINT "ShortlistDecision_jobInteractionId_fkey" FOREIGN KEY ("jobInteractionId") REFERENCES "JobInteraction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ShortlistDecision" ADD CONSTRAINT "ShortlistDecision_jobSearchId_fkey" FOREIGN KEY ("jobSearchId") REFERENCES "JobSearch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The boards settled before this table existed, rebuilt from the event log.
--
-- A commit stamps ONE instant on everything it writes: each role's
-- SHORTLISTED / DEFERRED / CLOSED event, the company's SHORTLIST_RAN event,
-- and a role search's settledAt. So an event at exactly that instant is that
-- commit's decision on that role, and the join is an equality, not a window.
-- What the event log never kept is Hank's side, so agentVerdict and
-- eliminatedBy stay null on all of these. A commit that changed no status on a
-- role (a pick that was already shortlisted) wrote no event and is not here.

-- A role search's commit. Searches settled together share the instant; the
-- one a held role still points at is its own, and a role whose marker the
-- commit cleared goes to the earliest of them.
INSERT INTO "ShortlistDecision" ("id", "userId", "jobInteractionId", "jobSearchId", "verdict", "decidedAt")
SELECT DISTINCT ON (e."id")
    'event_' || e."id",
    ji."userId",
    ji."id",
    js."id",
    (CASE e."type"
        WHEN 'SHORTLISTED' THEN 'PICK'
        WHEN 'DEFERRED' THEN 'BORDERLINE'
        ELSE 'PASS'
    END)::"ProposedVerdict",
    e."occurredAt"
FROM "JobEvent" e
JOIN "JobInteraction" ji ON ji."id" = e."jobInteractionId"
JOIN "JobSearch" js ON js."userId" = ji."userId" AND js."settledAt" = e."occurredAt"
WHERE e."type" IN ('SHORTLISTED', 'DEFERRED', 'CLOSED')
ORDER BY e."id", (ji."jobSearchId" IS NOT DISTINCT FROM js."id") DESC, js."createdAt";

-- A company board's commit. The events a search's commit wrote at the
-- companies behind its picks carry the same instant as that company's
-- SHORTLIST_RAN, and were taken above.
INSERT INTO "ShortlistDecision" ("id", "userId", "jobInteractionId", "verdict", "decidedAt")
SELECT DISTINCT ON (e."id")
    'event_' || e."id",
    ji."userId",
    ji."id",
    (CASE e."type"
        WHEN 'SHORTLISTED' THEN 'PICK'
        WHEN 'DEFERRED' THEN 'BORDERLINE'
        ELSE 'PASS'
    END)::"ProposedVerdict",
    e."occurredAt"
FROM "CompanyEvent" ce
JOIN "Job" j ON j."companyId" = ce."companyId"
JOIN "JobInteraction" ji ON ji."jobId" = j."id" AND ji."userId" = ce."userId"
JOIN "JobEvent" e ON e."jobInteractionId" = ji."id" AND e."occurredAt" = ce."occurredAt"
WHERE ce."type" = 'SHORTLIST_RAN'
  AND e."type" IN ('SHORTLISTED', 'DEFERRED', 'CLOSED')
  AND NOT EXISTS (
      SELECT 1 FROM "JobSearch" js
      WHERE js."userId" = ce."userId" AND js."settledAt" = ce."occurredAt"
  )
ORDER BY e."id";
