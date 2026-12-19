-- The Greenhouse reader learned to flag a form's cover-letter field after some
-- forms were cached, and an ok/empty read is never refetched (questionsRefresh.ts),
-- so those forms still claim no cover letter. Clearing the cache makes the next
-- view read the form again. Only open postings nobody has started on: a role a
-- user has drafted for or applied to keeps the questions its drafts answered.
UPDATE "Job" j
SET "applicationQuestions" = NULL
WHERE j."applicationQuestions"->>'status' IN ('ok', 'empty')
  AND NOT (j."applicationQuestions" ? 'coverLetter')
  AND j."sourceUrl" ILIKE '%greenhouse%'
  AND j."closedAt" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "JobInteraction" ji
    WHERE ji."jobId" = j.id
      AND (ji."draftDecision" IS NOT NULL
        OR ji.status IN ('APPLYING', 'APPLIED', 'RESPONDED', 'INTERVIEW_SCHEDULED',
          'INTERVIEW_DEBRIEF', 'WAITING_ON_RESPONSE', 'OFFERED', 'REJECTED'))
  );
