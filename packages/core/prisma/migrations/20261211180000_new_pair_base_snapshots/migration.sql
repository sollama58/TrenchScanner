-- New Pairs base snapshots and outcomes, the runner model's training rows (owner's go-ahead
-- 2026-12-11; packages/core/src/newPairs/outcomes.ts), and the archived series of a token that had
-- one. A new table and a nullable column on the small archive table; safe to re-run.
SET LOCAL lock_timeout = '5s';

-- CreateTable
CREATE TABLE IF NOT EXISTS "NewPairBaseSnapshot" (
    "id" BIGSERIAL NOT NULL,
    "mint" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "ageHours" DOUBLE PRECISION NOT NULL,
    "stage" TEXT NOT NULL,
    "baseScore" DOUBLE PRECISION NOT NULL,
    "newPairScore" DOUBLE PRECISION,
    "price" DOUBLE PRECISION NOT NULL,
    "mcap" DOUBLE PRECISION,
    "liquidity" DOUBLE PRECISION,
    "holders" INTEGER,
    "baseLow" DOUBLE PRECISION NOT NULL,
    "baseHigh" DOUBLE PRECISION NOT NULL,
    "features" JSONB NOT NULL,
    "outcome" TEXT NOT NULL DEFAULT 'open',
    "outcomeAt" TIMESTAMP(3),
    "maxPrice" DOUBLE PRECISION,
    "minPrice" DOUBLE PRECISION,
    "maxMove" DOUBLE PRECISION,
    "minMove" DOUBLE PRECISION,

    CONSTRAINT "NewPairBaseSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NewPairBaseSnapshot_outcome_mint_idx" ON "NewPairBaseSnapshot"("outcome", "mint");
CREATE INDEX IF NOT EXISTS "NewPairBaseSnapshot_mint_at_idx" ON "NewPairBaseSnapshot"("mint", "at" DESC);
CREATE INDEX IF NOT EXISTS "NewPairBaseSnapshot_at_idx" ON "NewPairBaseSnapshot"("at");

-- AlterTable
ALTER TABLE "NewPairArchive" ADD COLUMN IF NOT EXISTS "series" JSONB;
