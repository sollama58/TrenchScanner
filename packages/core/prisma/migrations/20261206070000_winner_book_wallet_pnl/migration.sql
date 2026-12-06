-- The winner book's top wallets, each read once for its lifetime Solana profit from CoinGecko's
-- Analyst key before it expires on 2026-12-31 (user decision 2026-12-06). New tables only; safe to
-- re-run.
CREATE TABLE IF NOT EXISTS "CgWalletPnl" (
    "wallet" TEXT NOT NULL,
    "bookRank" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3),
    "fetchedAt" TIMESTAMP(3),
    "queuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "realizedPnlUsd" DOUBLE PRECISION,
    "unrealizedPnlUsd" DOUBLE PRECISION,
    "tokens" INTEGER,
    "coinsStored" INTEGER,
    CONSTRAINT "CgWalletPnl_pkey" PRIMARY KEY ("wallet")
);
CREATE INDEX IF NOT EXISTS "CgWalletPnl_status_bookRank_idx" ON "CgWalletPnl"("status", "bookRank");

CREATE TABLE IF NOT EXISTS "CgWalletPnlCoin" (
    "wallet" TEXT NOT NULL,
    "mint" TEXT NOT NULL,
    "symbol" TEXT,
    "name" TEXT,
    "realizedPnlUsd" DOUBLE PRECISION,
    "unrealizedPnlUsd" DOUBLE PRECISION,
    "avgBuyPriceUsd" DOUBLE PRECISION,
    "avgSellPriceUsd" DOUBLE PRECISION,
    "buyCount" INTEGER,
    "sellCount" INTEGER,
    "buyTokens" DOUBLE PRECISION,
    "sellTokens" DOUBLE PRECISION,
    "buyUsd" DOUBLE PRECISION,
    "sellUsd" DOUBLE PRECISION,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CgWalletPnlCoin_pkey" PRIMARY KEY ("wallet", "mint")
);
CREATE INDEX IF NOT EXISTS "CgWalletPnlCoin_mint_idx" ON "CgWalletPnlCoin"("mint");
