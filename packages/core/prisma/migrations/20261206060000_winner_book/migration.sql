-- The winner book (user ask 2026-12-06): each graded coin's top traders, read once from CoinGecko's
-- Analyst key before it expires on 2026-12-31 and kept here for good. New tables only; safe to
-- re-run.
CREATE TABLE IF NOT EXISTS "CgTopTraderFetch" (
    "mint" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "lastAnchorAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3),
    "fetchedAt" TIMESTAMP(3),
    "traders" INTEGER,
    "queuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CgTopTraderFetch_pkey" PRIMARY KEY ("mint")
);
CREATE INDEX IF NOT EXISTS "CgTopTraderFetch_status_priority_lastAnchorAt_idx"
    ON "CgTopTraderFetch"("status", "priority", "lastAnchorAt");

CREATE TABLE IF NOT EXISTS "CgTopTrader" (
    "mint" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "realizedPnlUsd" DOUBLE PRECISION,
    "unrealizedPnlUsd" DOUBLE PRECISION,
    "tokenBalance" DOUBLE PRECISION,
    "avgBuyPriceUsd" DOUBLE PRECISION,
    "avgSellPriceUsd" DOUBLE PRECISION,
    "buyCount" INTEGER,
    "sellCount" INTEGER,
    "buyTokens" DOUBLE PRECISION,
    "sellTokens" DOUBLE PRECISION,
    "buyUsd" DOUBLE PRECISION,
    "sellUsd" DOUBLE PRECISION,
    "label" TEXT,
    "name" TEXT,
    "addressType" TEXT,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CgTopTrader_pkey" PRIMARY KEY ("mint", "wallet")
);
CREATE INDEX IF NOT EXISTS "CgTopTrader_wallet_idx" ON "CgTopTrader"("wallet");
