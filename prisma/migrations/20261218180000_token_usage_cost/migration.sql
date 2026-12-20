-- TokenUsage.costUsd: what each call cost, priced at the moment it was made.
--
-- Until now cost was derived on every read from one static table, which
-- (a) priced every past row at whatever the table said today and (b) had gone
-- stale: no DeepSeek price change since June (peak / off-peak billing, the
-- V4.1 Flash price, per-search fees) and Opus 4.8 priced as Opus 4.
--
-- The eras below mirror src/server/platform/runs/pricing.ts as of this
-- migration. That file prices every row written after it; this backfill prices
-- the ones written before.

CREATE OR REPLACE FUNCTION pg_temp.deepseek_peak(at timestamp, weekdays_only boolean)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  -- "createdAt" is a UTC timestamp without a zone, so its hour and weekday are
  -- UTC's. Peak hours are 09:00-12:00 and 14:00-18:00 Beijing, the same date.
  SELECT NOT (at::date = ANY (ARRAY[
      '2026-01-01', '2026-01-02', '2026-01-03',
      '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19',
      '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
      '2026-04-04', '2026-04-05', '2026-04-06',
      '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
      '2026-06-19', '2026-06-20', '2026-06-21',
      '2026-09-25', '2026-09-26', '2026-09-27',
      '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05',
      '2026-10-06', '2026-10-07',
      '2027-01-01', '2027-01-02', '2027-01-03',
      '2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09',
      '2027-02-10', '2027-02-11', '2027-02-12', '2027-02-13',
      '2027-04-03', '2027-04-04', '2027-04-05',
      '2027-05-01', '2027-05-02', '2027-05-03', '2027-05-04', '2027-05-05',
      '2027-06-09',
      '2027-09-15',
      '2027-10-01', '2027-10-02', '2027-10-03', '2027-10-04', '2027-10-05',
      '2027-10-06', '2027-10-07'
    ]::date[]))
    AND NOT (weekdays_only AND extract(isodow FROM at) IN (6, 7))
    AND extract(hour FROM at) IN (1, 2, 3, 6, 7, 8, 9)
$$;

CREATE OR REPLACE FUNCTION pg_temp.token_usage_cost_usd(
  p_model text,
  p_at timestamp,
  p_input bigint,
  p_output bigint,
  p_cache_create bigint,
  p_cache_read bigint,
  p_web_search bigint
) RETURNS double precision LANGUAGE sql IMMUTABLE AS $$
  WITH era (models, starts, input, cache_create, cache_read, output, web_search, peak) AS (
    VALUES
      -- DeepSeek Flash. `deepseek-v4-flash` has been served (and billed) as
      -- V4.1 Flash since 2026-09-10.
      (ARRAY['deepseek-flash', 'deepseek-v4-flash'], NULL::timestamp,
        0.14::numeric, 0.14::numeric, 0.0028::numeric, 0.28::numeric, 0::numeric, NULL::text),
      (ARRAY['deepseek-flash', 'deepseek-v4-flash'], '2026-08-16 16:00:00'::timestamp,
        0.22, 0.22, 0.007, 0.66, 0, 'every_day'),
      (ARRAY['deepseek-flash', 'deepseek-v4-flash'], '2026-08-22 16:00:00'::timestamp,
        0.22, 0.22, 0.007, 0.66, 0, 'weekdays'),
      (ARRAY['deepseek-flash', 'deepseek-v4-flash'], '2026-09-09 16:00:00'::timestamp,
        0.15, 0.15, 0.003, 0.6, 0, 'weekdays'),
      (ARRAY['deepseek-flash', 'deepseek-v4-flash'], '2026-10-31 16:00:00'::timestamp,
        0.15, 0.15, 0.003, 0.6, 0.75, 'weekdays'),
      (ARRAY['deepseek-flash', 'deepseek-v4-flash'], '2026-11-18 04:00:00'::timestamp,
        0.15, 0.15, 0.003, 0.6, 0, 'weekdays'),
      -- DeepSeek V4 Pro.
      (ARRAY['deepseek-v4-pro'], NULL::timestamp,
        0.435, 0.435, 0.003625, 0.87, 0, NULL),
      (ARRAY['deepseek-v4-pro'], '2026-08-16 16:00:00'::timestamp,
        0.66, 0.66, 0.022, 1.98, 0, 'every_day'),
      (ARRAY['deepseek-v4-pro'], '2026-08-22 16:00:00'::timestamp,
        0.66, 0.66, 0.022, 1.98, 0, 'weekdays'),
      (ARRAY['deepseek-v4-pro'], '2026-10-31 16:00:00'::timestamp,
        0.66, 0.66, 0.022, 1.98, 0.75, 'weekdays'),
      (ARRAY['deepseek-v4-pro'], '2026-11-18 04:00:00'::timestamp,
        0.66, 0.66, 0.022, 1.98, 0, 'weekdays'),
      -- Anthropic: one price each, cache write 1.25x input, search $10 / 1k.
      (ARRAY['claude-sonnet-5-5'], NULL::timestamp, 2, 2.5, 0.1, 10, 10, NULL),
      (ARRAY['claude-haiku-4-5'], NULL::timestamp, 1, 1.25, 0.1, 5, 10, NULL),
      (ARRAY['claude-opus-5-5'], NULL::timestamp, 4, 5, 0.2, 20, 10, NULL),
      (ARRAY['claude-opus-4-8'], NULL::timestamp, 5, 6.25, 0.5, 25, 10, NULL),
      (ARRAY['claude-sonnet-4-6'], NULL::timestamp, 3, 3.75, 0.3, 15, 10, NULL)
  ),
  in_force AS (
    SELECT input, cache_create, cache_read, output, web_search, peak
    FROM era
    WHERE p_model = ANY (models) AND (starts IS NULL OR starts <= p_at)
    ORDER BY starts DESC NULLS LAST
    LIMIT 1
  ),
  -- A model this table doesn't know is priced as Sonnet 4.6, as in pricing.ts.
  rates AS (
    SELECT * FROM in_force
    UNION ALL
    SELECT 3, 3.75, 0.3, 15, 10, NULL
    WHERE NOT EXISTS (SELECT 1 FROM in_force)
  )
  SELECT (
    (p_input * input + p_output * output
      + p_cache_create * cache_create + p_cache_read * cache_read) / 1000000
      * CASE WHEN peak IS NOT NULL AND pg_temp.deepseek_peak(p_at, peak = 'weekdays')
          THEN 2 ELSE 1 END
    + p_web_search * web_search / 1000
  )::double precision
  FROM rates
$$;

-- IF NOT EXISTS, so a run interrupted after this line can be run again.
ALTER TABLE "TokenUsage" ADD COLUMN IF NOT EXISTS "costUsd" DOUBLE PRECISION;

UPDATE "TokenUsage"
SET "costUsd" = pg_temp.token_usage_cost_usd(
  "model",
  "createdAt",
  "inputTokens",
  "outputTokens",
  "cacheCreationInputTokens",
  "cacheReadInputTokens",
  "webSearchRequests"
);

-- Prisma runs each statement on its own, and the app keeps writing rows while
-- the backfill runs, so it can leave rows unpriced. One DO block is one
-- transaction: lock out writers, price what came in meanwhile, then require it.
DO $$
BEGIN
  LOCK TABLE "TokenUsage" IN SHARE ROW EXCLUSIVE MODE;
  UPDATE "TokenUsage"
  SET "costUsd" = pg_temp.token_usage_cost_usd(
    "model",
    "createdAt",
    "inputTokens",
    "outputTokens",
    "cacheCreationInputTokens",
    "cacheReadInputTokens",
    "webSearchRequests"
  )
  WHERE "costUsd" IS NULL;
  ALTER TABLE "TokenUsage" ALTER COLUMN "costUsd" SET NOT NULL;
END $$;
