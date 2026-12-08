-- Where an on-chain Overhang reading's price and liquidity came from, or why it has none (the
-- first day, 2026-12-08: 12 of 15 coins had no ratio and the rows could not say why). Written by
-- ownOverhangJob.ts; null on older rows. A day-old table of a few dozen rows. Safe to re-run.
SET LOCAL lock_timeout = '5s';
ALTER TABLE "OwnOverhangReading" ADD COLUMN IF NOT EXISTS "market" TEXT;
