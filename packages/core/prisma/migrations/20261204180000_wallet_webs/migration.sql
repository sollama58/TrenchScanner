-- The wallet webs and behaviour types (coin simulator study 2026-12-03, notes/coin-simulator-2026-12
-- README section 4 item 2; owner pick "Store stream and record buyer mix"), rebuilt hourly by the
-- trainer's walletWebJob.ts. Read by the scanner for the recorded-only buyer mix at each decision.
-- New tables, so nothing is locked. Safe to re-run.
CREATE TABLE IF NOT EXISTS "WalletWeb" (
    "wallet" TEXT NOT NULL,
    "webId" TEXT,
    "size" INTEGER NOT NULL,
    "creatorTied" BOOLEAN NOT NULL,
    "leader" TEXT,
    "coins" INTEGER NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WalletWeb_pkey" PRIMARY KEY ("wallet")
);

CREATE INDEX IF NOT EXISTS "WalletWeb_webId_idx" ON "WalletWeb"("webId");

CREATE TABLE IF NOT EXISTS "WalletBehaviour" (
    "wallet" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "coins" INTEGER NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WalletBehaviour_pkey" PRIMARY KEY ("wallet")
);
