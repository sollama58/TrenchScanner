-- The washed bundle beside the Block 0 figures (user ask 2026-12-05, "show those wash bundles"):
-- in the launch's first ~5 seconds, the % of supply sold and bought back in the same slot by other
-- wallets, how many wallets bought it back, and the % of supply they hold now. Written by the scan
-- from 2026-12-06; null on older rows and where the launch read had no slots. Display only: no
-- filter or model reads them from here. Safe to re-run.
SET LOCAL lock_timeout = '5s';
ALTER TABLE "TokenSnapshot" ADD COLUMN IF NOT EXISTS "washSoldPct" DOUBLE PRECISION;
ALTER TABLE "TokenSnapshot" ADD COLUMN IF NOT EXISTS "washRebuyers" INTEGER;
ALTER TABLE "TokenSnapshot" ADD COLUMN IF NOT EXISTS "washHeldPct" DOUBLE PRECISION;
