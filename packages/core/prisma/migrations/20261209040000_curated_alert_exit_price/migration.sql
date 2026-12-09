-- Each call priced on the exit model (worker jobs/alertExitPricing.ts; user picks 2026-12-09: the
-- Profit stat from the exit model, every alert bought at its own time). Nullable columns with no
-- default are catalog-only changes on a large table; the lock timeout keeps a long reader from
-- holding the deploy.
SET LOCAL lock_timeout = '5s';
ALTER TABLE "CuratedAlert" ADD COLUMN IF NOT EXISTS "exitPricedAt" TIMESTAMP(3);
ALTER TABLE "CuratedAlert" ADD COLUMN IF NOT EXISTS "exitReturnPct" DOUBLE PRECISION;
