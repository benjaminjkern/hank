-- A company that posts its openings nowhere we could read them — it hires by
-- email or referral, or has no careers page at all — is a different finding
-- from a board that exists and couldn't be read (CANNOT_SCRAPE), and nothing a
-- better reader would change.
ALTER TYPE "CompanyBlockReason" ADD VALUE 'NO_PUBLIC_BOARD';
