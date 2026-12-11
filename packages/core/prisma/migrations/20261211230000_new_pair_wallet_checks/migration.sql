-- New Pairs wallet checks (owner ask 2026-12-11): the alert screen's linked, exchange-funded and
-- fresh-wallet readings over each holder sample's top 25, and each mint's Token-2022 extensions
-- (apps/worker/src/jobs/newPairsWalletChecks.ts). Nullable columns, no default: no rewrite, and
-- safe to re-run.
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "NewPairHolderSample" ADD COLUMN IF NOT EXISTS "walletsReadAt" TIMESTAMP(3);
ALTER TABLE "NewPairHolderSample" ADD COLUMN IF NOT EXISTS "walletsChecked" INTEGER;
ALTER TABLE "NewPairHolderSample" ADD COLUMN IF NOT EXISTS "linkedCount" INTEGER;
ALTER TABLE "NewPairHolderSample" ADD COLUMN IF NOT EXISTS "cexFundedCount" INTEGER;
ALTER TABLE "NewPairHolderSample" ADD COLUMN IF NOT EXISTS "cexFundedHolders" INTEGER;
ALTER TABLE "NewPairHolderSample" ADD COLUMN IF NOT EXISTS "freshCount" INTEGER;

-- AlterTable
ALTER TABLE "NewPairToken" ADD COLUMN IF NOT EXISTS "mintExtensions" TEXT[];
