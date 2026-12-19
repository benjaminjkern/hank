-- A close reason belongs to CLOSED and a defer reason to DEFERRED; logJobEvents
-- now drops both when a role leaves that status. This clears the rows that
-- left before that rule existed (an applied role still reading "not a match").
-- NEW / SCANNED keep their close reason: on those rows it is the pending pass a
-- board round proposed, which its commit writes.
UPDATE "JobInteraction"
SET "closeReason" = NULL, "closeNote" = NULL
WHERE status NOT IN ('CLOSED', 'NEW', 'SCANNED')
  AND ("closeReason" IS NOT NULL OR "closeNote" IS NOT NULL);

UPDATE "JobInteraction"
SET "deferReason" = NULL, "deferNote" = NULL
WHERE status <> 'DEFERRED'
  AND ("deferReason" IS NOT NULL OR "deferNote" IS NOT NULL);

-- A company set aside because its board couldn't be read kept the reader's raw
-- error as its note ("scrape failed: not a recognized ATS URL (greenhouse /
-- lever / …)"), which the company page, the dashboard and the status line all
-- show. Same plain wording the walkthrough now writes (refreshBoard.ts).
UPDATE "CompanyInteraction"
SET "blockNote" = CASE
  WHEN "blockNote" ILIKE 'scrape failed: not a recognized ATS URL%'
    OR "blockNote" ILIKE 'scrape failed: no reader for%'
    THEN 'Their careers page isn''t a job board I know how to read.'
  ELSE 'I couldn''t read their board.'
END
WHERE "blockNote" ILIKE 'scrape failed:%';

-- A company's in flight / in process / caught up status is derived from its
-- roles (engagement.ts), but only marking a role applied used to re-derive it,
-- so a rejection, reply or interview logged afterwards left it stale. logJobEvents
-- now re-derives after every batch; this brings the existing rows in line.
-- Same precedence as deriveCompanyEngagement. A CAUGHT_UP the user set by hand
-- with an unanswered application still out is their call, so this only fixes
-- rows the derivation itself wrote (in flight / in process) and a caught-up
-- company where an employer has since engaged.
UPDATE "CompanyInteraction" ci
SET status = d.derived::"CompanyStatus"
FROM (
  SELECT ci2."userId", ci2."companyId",
    CASE
      WHEN bool_or(ji.status IN ('RESPONDED', 'INTERVIEW_SCHEDULED', 'INTERVIEW_DEBRIEF', 'WAITING_ON_RESPONSE', 'OFFERED')) THEN 'IN_PROCESS'
      WHEN bool_or(ji.status = 'APPLIED') THEN 'IN_FLIGHT'
      ELSE 'CAUGHT_UP'
    END AS derived
  FROM "CompanyInteraction" ci2
  LEFT JOIN "Job" j ON j."companyId" = ci2."companyId"
  LEFT JOIN "JobInteraction" ji ON ji."jobId" = j.id AND ji."userId" = ci2."userId"
  WHERE ci2.status IN ('IN_FLIGHT', 'IN_PROCESS', 'CAUGHT_UP')
  GROUP BY ci2."userId", ci2."companyId"
) d
WHERE ci."userId" = d."userId"
  AND ci."companyId" = d."companyId"
  AND ci.status::text <> d.derived
  AND (ci.status IN ('IN_FLIGHT', 'IN_PROCESS') OR d.derived = 'IN_PROCESS');
