-- Where a New Pairs base snapshot came from: the live scoring pass, or the history backfill
-- (packages/core/src/newPairs/backfill.ts) replayed on past hourly candles without holders. A
-- column with a constant default on a new, small table; safe to re-run.
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "NewPairBaseSnapshot" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'live';
