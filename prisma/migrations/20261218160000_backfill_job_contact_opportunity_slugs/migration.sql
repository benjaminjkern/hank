-- Backfill the slugs every create path has minted since August but rows from
-- before then never got: Job (10,366 null), Contact (7) and Opportunity (3).
-- Same shapes as the minters (jobSlug.ts, contactSlug.ts, opportunitySlug.ts,
-- db/mintSlug.ts): the slugify / capSlug below are shared/utils/slugify.ts, and
-- each row walks the same candidate list, checked against the unique index row
-- by row so it sees the slugs minted before it.

CREATE FUNCTION pg_temp.slugify(s text, max_len int) RETURNS text AS $$
DECLARE out text;
BEGIN
  out := regexp_replace(regexp_replace(lower(coalesce(s, '')), '[^a-z0-9]+', '-', 'g'), '^-+|-+$', '', 'g');
  IF max_len IS NOT NULL AND length(out) > max_len THEN
    out := regexp_replace(left(out, max_len), '-+$', '');
  END IF;
  RETURN out;
END $$ LANGUAGE plpgsql IMMUTABLE;

CREATE FUNCTION pg_temp.cap_slug(s text) RETURNS text AS $$
  SELECT CASE WHEN length(s) > 80 THEN regexp_replace(left(s, 80), '-+$', '') ELSE s END;
$$ LANGUAGE sql IMMUTABLE;

-- slugCandidateAt: the named candidates in order, then {base}-2, {base}-3, …;
-- past 500 tries the row's own id, which is always free.
CREATE FUNCTION pg_temp.candidate_at(cands text[], fallback text, i int) RETURNS text AS $$
  SELECT CASE
    WHEN i > 500 THEN fallback
    WHEN i < array_length(cands, 1) THEN cands[i + 1]
    ELSE pg_temp.cap_slug(cands[1] || '-' || (i - array_length(cands, 1) + 2))
  END;
$$ LANGUAGE sql IMMUTABLE;

DO $$
DECLARE
  r record;
  base text;
  company_part text;
  loc text;
  dept text;
  cands text[];
  pick text;
  i int;
BEGIN
  FOR r IN
    SELECT j.id, j.title, j."locationAndArrangement" AS location, j.department,
           co.slug AS company_slug, coalesce(co.name, j."companyName") AS company_name
    FROM "Job" j
    LEFT JOIN "Company" co ON co.id = j."companyId"
    WHERE j.slug IS NULL
    ORDER BY j."createdAt", j.id
  LOOP
    company_part := CASE
      WHEN nullif(trim(r.company_slug), '') IS NOT NULL THEN pg_temp.slugify(r.company_slug, 40)
      WHEN r.company_name IS NOT NULL THEN pg_temp.slugify(r.company_name, 40)
      ELSE ''
    END;
    base := pg_temp.cap_slug(coalesce(nullif(concat_ws('-', nullif(company_part, ''),
      coalesce(nullif(pg_temp.slugify(r.title, 60), ''), 'role')), ''), 'job'));
    cands := ARRAY[base];
    loc := pg_temp.slugify(r.location, 24);
    IF loc <> '' THEN cands := cands || pg_temp.cap_slug(base || '-' || loc); END IF;
    dept := pg_temp.slugify(r.department, 24);
    IF dept <> '' THEN cands := cands || pg_temp.cap_slug(base || '-' || dept); END IF;

    i := 0;
    LOOP
      pick := pg_temp.candidate_at(cands, r.id, i);
      EXIT WHEN NOT EXISTS (SELECT 1 FROM "Job" WHERE slug = pick);
      i := i + 1;
    END LOOP;
    UPDATE "Job" SET slug = pick WHERE id = r.id;
  END LOOP;

  FOR r IN SELECT id, name FROM "Contact" WHERE slug IS NULL ORDER BY "createdAt", id LOOP
    base := pg_temp.cap_slug(coalesce(nullif(pg_temp.slugify(r.name, 48), ''), 'contact'));
    i := 0;
    LOOP
      pick := pg_temp.candidate_at(ARRAY[base], r.id, i);
      EXIT WHEN NOT EXISTS (SELECT 1 FROM "Contact" WHERE slug = pick);
      i := i + 1;
    END LOOP;
    UPDATE "Contact" SET slug = pick WHERE id = r.id;
  END LOOP;

  FOR r IN SELECT id, label FROM "Opportunity" WHERE slug IS NULL ORDER BY "createdAt", id LOOP
    base := pg_temp.cap_slug(coalesce(nullif(pg_temp.slugify(r.label, 60), ''), 'lead'));
    i := 0;
    LOOP
      pick := pg_temp.candidate_at(ARRAY[base], r.id, i);
      EXIT WHEN NOT EXISTS (SELECT 1 FROM "Opportunity" WHERE slug = pick);
      i := i + 1;
    END LOOP;
    UPDATE "Opportunity" SET slug = pick WHERE id = r.id;
  END LOOP;
END $$;

-- Memory notes still addressed by a job's cuid move to its slug path, and pick
-- up the job FK. A note whose job was deleted keeps its cuid path: there is no
-- slug to move it to, and notes outlive their entity on purpose.
UPDATE "MemoryNote" m
SET path = 'jobs/' || j.slug || '.md', "jobId" = j.id
FROM "Job" j
WHERE m.path = 'jobs/' || j.id || '.md'
  AND j.slug IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "MemoryNote" m2
    WHERE m2."userId" = m."userId" AND m2.path = 'jobs/' || j.slug || '.md'
  );
UPDATE "MemoryNote" m
SET path = 'opportunities/' || o.slug || '.md', "opportunityId" = o.id
FROM "Opportunity" o
WHERE m.path = 'opportunities/' || o.id || '.md'
  AND o.slug IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "MemoryNote" m2
    WHERE m2."userId" = m."userId" AND m2.path = 'opportunities/' || o.slug || '.md'
  );

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Job" WHERE slug IS NULL)
    OR EXISTS (SELECT 1 FROM "Contact" WHERE slug IS NULL)
    OR EXISTS (SELECT 1 FROM "Opportunity" WHERE slug IS NULL) THEN
    RAISE EXCEPTION 'slug backfill left a null slug';
  END IF;
END $$;
