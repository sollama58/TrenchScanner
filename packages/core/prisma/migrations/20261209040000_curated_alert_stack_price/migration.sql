-- Each call priced on the trading models (worker jobs/alertStackPricing.ts; user ask 2026-12-09:
-- the Profit stat shown from the best entry and exit models). Nullable columns with no default are
-- catalog-only changes on a large table; the lock timeout keeps a long reader from holding the deploy.
SET LOCAL lock_timeout = '5s';
ALTER TABLE "CuratedAlert" ADD COLUMN IF NOT EXISTS "stackPricedAt" TIMESTAMP(3);
ALTER TABLE "CuratedAlert" ADD COLUMN IF NOT EXISTS "stackBought" BOOLEAN;
ALTER TABLE "CuratedAlert" ADD COLUMN IF NOT EXISTS "stackBuySec" INTEGER;
ALTER TABLE "CuratedAlert" ADD COLUMN IF NOT EXISTS "stackReturnPct" DOUBLE PRECISION;
