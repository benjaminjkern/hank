-- How many postings the last read returned from a board that has more, so a
-- list of a company's roles can say it isn't the whole board.
ALTER TABLE "Company" ADD COLUMN "partialBoardCount" INTEGER;

-- Boards read by a saved plan stop at exactly 60 postings (each one opened) or
-- 300 (list only). A last run that landed on either number stopped there.
UPDATE "Company" AS c
SET "partialBoardCount" = r."jobsLastRun"
FROM "BoardReader" AS r
WHERE r.id = c."boardReaderId"
  AND r."jobsLastRun" IN (60, 300);
