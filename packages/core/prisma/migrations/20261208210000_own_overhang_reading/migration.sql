-- Overhang read from the chain, holders first (owner ask 2026-12-08): a series of readings after
-- each model call, kept by the scanner's ownOverhangJob.ts beside CoinGecko's (OverhangReading).
-- Recorded only. A new table, so nothing is locked. Safe to re-run.
CREATE TABLE IF NOT EXISTS "OwnOverhangReading" (
    "id" TEXT NOT NULL,
    "mintAddress" TEXT NOT NULL,
    "alertAt" TIMESTAMP(3) NOT NULL,
    "curatedAlertId" TEXT,
    "minute" INTEGER NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL,
    "priceSol" DOUBLE PRECISION,
    "liquiditySol" DOUBLE PRECISION,
    "supplyTokens" DOUBLE PRECISION,
    "holdersRead" INTEGER NOT NULL,
    "holdersCosted" INTEGER NOT NULL,
    "holdersInProfit" INTEGER NOT NULL,
    "heldTokens" DOUBLE PRECISION NOT NULL,
    "costedTokens" DOUBLE PRECISION NOT NULL,
    "inheritedTokens" DOUBLE PRECISION NOT NULL,
    "unknownTokens" DOUBLE PRECISION NOT NULL,
    "unsoldSol" DOUBLE PRECISION NOT NULL,
    "underwaterSol" DOUBLE PRECISION NOT NULL,
    "top5Share" DOUBLE PRECISION,
    "overhang" DOUBLE PRECISION,
    "credits" INTEGER NOT NULL,
    "wallets" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OwnOverhangReading_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "OwnOverhangReading_mintAddress_alertAt_minute_key" ON "OwnOverhangReading"("mintAddress", "alertAt", "minute");
CREATE INDEX IF NOT EXISTS "OwnOverhangReading_alertAt_idx" ON "OwnOverhangReading"("alertAt");
CREATE INDEX IF NOT EXISTS "OwnOverhangReading_readAt_idx" ON "OwnOverhangReading"("readAt");
