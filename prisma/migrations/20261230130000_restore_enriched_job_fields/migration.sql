-- Put back the location, pay, employment type and department that re-scrapes
-- blanked on roles the enrich pass had already filled. The enrichment's own
-- copy is still in "enrichedAttributes", so nothing is re-read or re-inferred.
--
-- The same rule as fillRoleAttrs (src/server/entities/jobs/enrichedRoleAttrs.ts):
-- pay, employment type and department only where the column is empty; location
-- where it is empty or doesn't state the work arrangement the posting does.
--
-- A re-scrape by code without that rule blanks them again, so deploy right after
-- applying this. Running it a second time changes nothing that is already right.

CREATE OR REPLACE FUNCTION pg_temp.conveys_arrangement(location text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(location ~* '\yremote\y|\yhybrid\y|\yon-?site\y|\yin-office\y', false)
$$;

CREATE OR REPLACE FUNCTION pg_temp.fill_location(scraped text, enriched text, arrangement text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN scraped IS NOT NULL
      AND (arrangement IS NULL OR pg_temp.conveys_arrangement(scraped))
      THEN scraped
    WHEN arrangement IS NULL
      OR coalesce(enriched, scraped) IS NULL
      OR pg_temp.conveys_arrangement(coalesce(enriched, scraped))
      THEN coalesce(enriched, scraped)
    WHEN arrangement = 'remote' THEN 'Remote · ' || coalesce(enriched, scraped)
    WHEN arrangement = 'hybrid' THEN coalesce(enriched, scraped) || ' · Hybrid'
    ELSE coalesce(enriched, scraped) || ' · On-site'
  END
$$;

WITH filled AS (
  SELECT
    id,
    pg_temp.fill_location(
      nullif("locationAndArrangement", ''),
      nullif("enrichedAttributes"->>'location', ''),
      CASE WHEN "enrichedAttributes"->>'remote' IN ('remote', 'hybrid', 'onsite')
        THEN "enrichedAttributes"->>'remote' END
    ) AS location,
    coalesce(nullif("compensation", ''), nullif("enrichedAttributes"->>'comp', '')) AS compensation,
    coalesce(nullif("employmentType", ''), nullif("enrichedAttributes"->>'employmentType', '')) AS employment_type,
    coalesce(nullif("department", ''), nullif("enrichedAttributes"->>'department', '')) AS department
  FROM "Job"
  WHERE jsonb_typeof("enrichedAttributes") = 'object'
)
UPDATE "Job" AS j
SET
  "locationAndArrangement" = filled.location,
  "compensation" = filled.compensation,
  "employmentType" = filled.employment_type,
  "department" = filled.department
FROM filled
WHERE filled.id = j.id
  AND (j."locationAndArrangement", j."compensation", j."employmentType", j."department")
    IS DISTINCT FROM (filled.location, filled.compensation, filled.employment_type, filled.department);
