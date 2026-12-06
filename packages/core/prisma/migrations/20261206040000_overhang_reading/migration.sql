-- Overhang readings (owner pick 2026-12-06, the Long Tail hackathon): the profit a coin's largest
-- wallets have not sold, read from CoinGecko's top holders and top traders around each model call
-- by the scanner's overhangJob.ts. Recorded only. A new table, so nothing is locked. Safe to re-run.
CREATE TABLE IF NOT EXISTS "OverhangReading" (
    "id" TEXT NOT NULL,
    "mintAddress" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "alertAt" TIMESTAMP(3) NOT NULL,
    "curatedAlertId" TEXT,
    "readAt" TIMESTAMP(3) NOT NULL,
    "priceUsd" DOUBLE PRECISION,
    "liquidityUsd" DOUBLE PRECISION,
    "marketCapUsd" DOUBLE PRECISION,
    "holdersRead" INTEGER NOT NULL,
    "tradersRead" INTEGER NOT NULL,
    "holdersUpdatedAt" TIMESTAMP(3),
    "walletsRead" INTEGER NOT NULL,
    "walletsWithBasis" INTEGER NOT NULL,
    "walletsInProfit" INTEGER NOT NULL,
    "walletsUnderwater" INTEGER NOT NULL,
    "unsoldProfitUsd" DOUBLE PRECISION NOT NULL,
    "underwaterUsd" DOUBLE PRECISION NOT NULL,
    "realizedUsd" DOUBLE PRECISION NOT NULL,
    "top5Share" DOUBLE PRECISION,
    "overhang" DOUBLE PRECISION,
    "overhangToMcap" DOUBLE PRECISION,
    "underwaterShare" DOUBLE PRECISION,
    "wallets" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OverhangReading_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "OverhangReading_mintAddress_kind_key" ON "OverhangReading"("mintAddress", "kind");
CREATE INDEX IF NOT EXISTS "OverhangReading_alertAt_idx" ON "OverhangReading"("alertAt");
