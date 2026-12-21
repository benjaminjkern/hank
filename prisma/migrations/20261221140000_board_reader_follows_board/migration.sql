-- A company's reader link is for ONE board: the plan that reads it, or the
-- verdict that nothing does. Rows whose board URL was repointed kept the link
-- to the reader learned for the board they left, so the next sync either runs
-- that plan against the wrong site or skips discovery on a board nobody has
-- looked at. Clear those; the next read of each starts from nothing.
--
-- `companyBoardFields` keeps this true from here on.

-- Mirrors boardMatchKey (platform/scrape/recipe/matchKey.ts): the origin plus
-- the first path segment, both lowercased. A space in the segment is spelled
-- %20, as the URL parser that wrote the stored keys spells it.
CREATE OR REPLACE FUNCTION pg_temp.board_match_key(url text) RETURNS text AS $$
  SELECT lower(m[1])
    || CASE WHEN m[2] = '' THEN '' ELSE '/' || replace(lower(m[2]), ' ', '%20') END
  FROM regexp_match(url, '^([a-zA-Z][a-zA-Z0-9+.-]*://[^/?#]+)/*([^/?#]*)') AS m
$$ LANGUAGE sql IMMUTABLE;

UPDATE "Company" c
SET "boardReaderId" = NULL
FROM "BoardReader" r
WHERE r."id" = c."boardReaderId"
  AND c."sourceUrl" IS NOT NULL
  AND pg_temp.board_match_key(c."sourceUrl") IS DISTINCT FROM r."matchKey";
