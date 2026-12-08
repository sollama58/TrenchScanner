-- Block one beside the Block 0 figures (user ask 2026-12-08, "add in Block 1 sniper detection"):
-- the wallets that bought in the slot right after the create's, block zero's aside - the % of
-- supply they hold now, how many there were, and the % they bought there. Written by the scan from
-- 2026-12-08; null on older rows and where the launch read had no slots. Display only: no filter,
-- screen or model reads them from here. Safe to re-run.
SET LOCAL lock_timeout = '5s';
ALTER TABLE "TokenSnapshot" ADD COLUMN IF NOT EXISTS "blockOneHeldPct" DOUBLE PRECISION;
ALTER TABLE "TokenSnapshot" ADD COLUMN IF NOT EXISTS "blockOneBuyers" INTEGER;
ALTER TABLE "TokenSnapshot" ADD COLUMN IF NOT EXISTS "blockOneBoughtPct" DOUBLE PRECISION;
