-- Store every company's board in the one form its reader names it
-- (`canonicalBoardUrl` in src/server/platform/scrape/index.ts, which is
-- `detectAts(url).boardUrl`). A search hit finds an existing company by its
-- board, and two spellings of one board would split it in two.
--
-- Each rule mirrors one provider's `detect` → `boardUrl`. A URL no rule matches
-- is left as it is, exactly as `canonicalBoardUrl` leaves a URL no provider
-- reads.

CREATE OR REPLACE FUNCTION pg_temp.canonical_board_url(url text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    -- Greenhouse, either host; an embed carries its board in `for=`.
    WHEN url ~* '^https?://(job-boards|boards)\.greenhouse\.io/embed/job_(board|app)(/js)?\?([^#]*&)?for=[^&#]+'
      THEN 'https://boards.greenhouse.io/'
        || substring(url FROM '(?i)[?&]for=([^&#]+)')
    WHEN url ~* '^https?://(job-boards|boards)\.greenhouse\.io/[^/?#]+'
      AND lower(substring(url FROM '(?i)^https?://[^/]+/([^/?#]+)')) <> 'embed'
      THEN 'https://boards.greenhouse.io/'
        || substring(url FROM '(?i)^https?://[^/]+/([^/?#]+)')
    -- Lever and Ashby: the account is the first path segment.
    WHEN url ~* '^https?://jobs\.lever\.co/[^/?#]+'
      THEN 'https://jobs.lever.co/'
        || substring(url FROM '(?i)^https?://[^/]+/([^/?#]+)')
    WHEN url ~* '^https?://jobs\.ashbyhq\.com/[^/?#]+'
      THEN 'https://jobs.ashbyhq.com/'
        || substring(url FROM '(?i)^https?://[^/]+/([^/?#]+)')
    -- Workable: apply.workable.com/{account}, never the account-less /j/ link.
    WHEN url ~* '^https?://apply\.workable\.com/[^/?#]+'
      AND substring(url FROM '(?i)^https?://[^/]+/([^/?#]+)') <> 'j'
      THEN 'https://apply.workable.com/'
        || substring(url FROM '(?i)^https?://[^/]+/([^/?#]+)')
    -- SmartRecruiters, either host.
    WHEN url ~* '^https?://(jobs|careers)\.smartrecruiters\.com/[^/?#]+'
      THEN 'https://jobs.smartrecruiters.com/'
        || substring(url FROM '(?i)^https?://[^/]+/([^/?#]+)')
    -- Workday on a tenant host: drop the locale and anything after the site.
    WHEN url ~ '^https?://[a-zA-Z0-9-]+\.wd[0-9]+\.myworkdayjobs\.com/([a-z]{2}-[A-Z]{2}/)?[^/?#]+'
      AND substring(url FROM '^https?://[^/]+/(?:[a-z]{2}-[A-Z]{2}/)?([^/?#]+)') <> 'wday'
      THEN 'https://'
        || lower(substring(url FROM '^https?://([^/]+)'))
        || '/'
        || substring(url FROM '^https?://[^/]+/(?:[a-z]{2}-[A-Z]{2}/)?([^/?#]+)')
    -- Workday on the shared host: …/recruiting/{tenant}/{site}.
    WHEN url ~ '^https?://wd[0-9]+\.myworkdaysite\.com/([a-z]{2}-[A-Z]{2}/)?recruiting/[^/?#]+/[^/?#]+'
      THEN 'https://'
        || lower(substring(url FROM '^https?://([^/]+)'))
        || substring(url FROM '^https?://[^/]+(?:/[a-z]{2}-[A-Z]{2})?(/recruiting/[^/?#]+/[^/?#]+)')
    -- Rippling: the board's job list.
    WHEN url ~ '^https?://ats\.rippling\.com/([a-z]{2}-[A-Z]{2}/)?[^/?#]+'
      THEN 'https://ats.rippling.com/'
        || substring(url FROM '^https?://[^/]+/(?:[a-z]{2}-[A-Z]{2}/)?([^/?#]+)')
        || '/jobs'
    -- JazzHR: the account's /apply page.
    WHEN url ~* '^https?://[a-z0-9-]+\.applytojob\.com'
      AND lower(substring(url FROM '(?i)^https?://([a-z0-9-]+)\.')) <> 'www'
      THEN 'https://'
        || substring(url FROM '(?i)^https?://([a-z0-9-]+)\.applytojob\.com')
        || '.applytojob.com/apply'
    -- Oracle Recruiting Cloud: everything up to the site.
    WHEN url ~* '^https?://[a-z0-9-]+\.fa\.[a-z0-9-]+\.oraclecloud\.com/hcmUI/CandidateExperience/([a-z]{2}/)?sites/[^/?#]+'
      THEN substring(url FROM '(?i)^(https?://[a-z0-9-]+\.fa\.[a-z0-9-]+\.oraclecloud\.com/hcmUI/CandidateExperience/(?:[a-z]{2}/)?sites/[^/?#]+)')
    ELSE url
  END
$$;

-- `sourceUrl` is unique, so a row whose canonical form another row already
-- holds keeps its spelling rather than failing the migration.
UPDATE "Company" c
SET "sourceUrl" = pg_temp.canonical_board_url(c."sourceUrl")
WHERE c."sourceUrl" IS NOT NULL
  AND pg_temp.canonical_board_url(c."sourceUrl") <> c."sourceUrl"
  AND NOT EXISTS (
    SELECT 1 FROM "Company" other
    WHERE other."sourceUrl" = pg_temp.canonical_board_url(c."sourceUrl")
  );
