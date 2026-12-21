-- Chat rows written while consecutive lines of one batch were joined with
-- nothing between them ("✓ Added A.✓ Added B."). Give each line the paragraph
-- of its own that recordTranscript writes it with. The two line openings below
-- are the only ones that ever followed another line directly.
UPDATE "ChatMessage" m
SET "content" = (
  SELECT jsonb_agg(
    CASE
      WHEN b.blk ->> 'type' = 'text' THEN jsonb_set(
        b.blk,
        '{text}',
        to_jsonb(regexp_replace(
          b.blk ->> 'text',
          '([.?!])(✓ Added |I couldn''t find a readable job board for )',
          E'\\1\n\n\\2',
          'g'
        ))
      )
      ELSE b.blk
    END
    ORDER BY b.ord
  )
  FROM jsonb_array_elements(m."content") WITH ORDINALITY AS b(blk, ord)
)
WHERE m."role" = 'ASSISTANT'
  AND jsonb_typeof(m."content") = 'array'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(m."content") AS blk
    WHERE blk ->> 'type' = 'text'
      AND blk ->> 'text' ~ '[.?!](✓ Added |I couldn''t find a readable job board for )'
  );
