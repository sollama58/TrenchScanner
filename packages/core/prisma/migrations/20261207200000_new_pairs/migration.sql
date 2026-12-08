-- New Pairs, moved from HolDEX (owner's ask 2026-12-07): graduated tokens, their stored series,
-- top-50 holder samples, detector cursors, Helius credits per day, the 14-day archive and the
-- admin settings (packages/core/src/newPairs). New tables only; safe to re-run.

-- CreateTable
CREATE TABLE IF NOT EXISTS "NewPairToken" (
    "id" BIGSERIAL NOT NULL,
    "mint" TEXT NOT NULL,
    "detector" TEXT NOT NULL,
    "launchpad" TEXT,
    "quoteMint" TEXT,
    "graduatedAt" TIMESTAMP(3) NOT NULL,
    "graduatedSource" TEXT NOT NULL,
    "graduationSig" TEXT,
    "graduationSlot" BIGINT,
    "status" TEXT NOT NULL DEFAULT 'new',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "name" TEXT,
    "symbol" TEXT,
    "logoUri" TEXT,
    "decimals" INTEGER,
    "jupLaunchpad" TEXT,
    "devWallet" TEXT,
    "tokenProgram" TEXT,
    "graduatedPool" TEXT,
    "priceUsd" DOUBLE PRECISION,
    "mcap" DOUBLE PRECISION,
    "liquidity" DOUBLE PRECISION,
    "holderCount" INTEGER,
    "peakMcap" DOUBLE PRECISION,
    "peakMcapAt" TIMESTAMP(3),
    "market" JSONB,
    "marketAt" TIMESTAMP(3),
    "marketSource" TEXT,
    "holdersAt" TIMESTAMP(3),
    "activeAt" TIMESTAMP(3),
    "nextMarketAt" TIMESTAMP(3),
    "recheckStep" INTEGER NOT NULL DEFAULT 0,
    "nextRecheckAt" TIMESTAMP(3),
    "lastPointAt" TIMESTAMP(3),
    "score" DOUBLE PRECISION,
    "scoreParts" JSONB,
    "scoredAt" TIMESTAMP(3),
    "rugged" BOOLEAN NOT NULL DEFAULT false,
    "holdersPending" BOOLEAN NOT NULL DEFAULT true,
    "unlistedReason" TEXT,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "hiddenAt" TIMESTAMP(3),
    "marks" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "NewPairToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "NewPairPoint" (
    "tokenId" BIGINT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "priceUsd" DOUBLE PRECISION,
    "mcap" DOUBLE PRECISION,
    "liquidity" DOUBLE PRECISION,
    "holderCount" INTEGER,
    "source" TEXT,

    CONSTRAINT "NewPairPoint_pkey" PRIMARY KEY ("tokenId","at")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "NewPairHolderSample" (
    "id" BIGSERIAL NOT NULL,
    "tokenId" BIGINT NOT NULL,
    "takenAt" TIMESTAMP(3) NOT NULL,
    "holderCount" INTEGER,
    "dustCount" INTEGER,
    "accounts" INTEGER,
    "pages" INTEGER,
    "complete" BOOLEAN NOT NULL DEFAULT true,
    "top1Pct" DOUBLE PRECISION,
    "top10Pct" DOUBLE PRECISION,
    "top50Pct" DOUBLE PRECISION,
    "devPct" DOUBLE PRECISION,
    "retention12" DOUBLE PRECISION,
    "newIn" INTEGER,
    "exits" INTEGER,
    "equalBags" BOOLEAN NOT NULL DEFAULT false,
    "credits" INTEGER,

    CONSTRAINT "NewPairHolderSample_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "NewPairHolderEntry" (
    "sampleId" BIGINT NOT NULL,
    "rank" INTEGER NOT NULL,
    "wallet" TEXT NOT NULL,
    "amount" DECIMAL(40,0) NOT NULL,

    CONSTRAINT "NewPairHolderEntry_pkey" PRIMARY KEY ("sampleId","rank")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "NewPairDetector" (
    "id" TEXT NOT NULL,
    "cursorSig" TEXT,
    "cursorSlot" BIGINT,
    "cursorTime" TIMESTAMP(3),
    "caughtUpAt" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "lastOkAt" TIMESTAMP(3),
    "lastHeliusAt" TIMESTAMP(3),
    "lastSource" TEXT,
    "lastError" TEXT,
    "foundTotal" BIGINT NOT NULL DEFAULT 0,
    "unhandledTotal" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "NewPairDetector_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "NewPairCreditDay" (
    "day" DATE NOT NULL,
    "source" TEXT NOT NULL,
    "credits" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "NewPairCreditDay_pkey" PRIMARY KEY ("day","source")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "NewPairArchive" (
    "mint" TEXT NOT NULL,
    "detector" TEXT,
    "launchpad" TEXT,
    "name" TEXT,
    "symbol" TEXT,
    "graduatedAt" TIMESTAMP(3) NOT NULL,
    "archivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "marks" JSONB NOT NULL DEFAULT '{}',
    "finalScore" DOUBLE PRECISION,
    "finalHolders" INTEGER,
    "finalMcap" DOUBLE PRECISION,
    "finalLiquidity" DOUBLE PRECISION,
    "firstMcap" DOUBLE PRECISION,
    "peakMcap" DOUBLE PRECISION,
    "rugged" BOOLEAN NOT NULL DEFAULT false,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "unlistedReason" TEXT,

    CONSTRAINT "NewPairArchive_pkey" PRIMARY KEY ("mint")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "NewPairSettings" (
    "id" TEXT NOT NULL DEFAULT 'newpairs',
    "minMcap" DOUBLE PRECISION NOT NULL DEFAULT 25000,
    "minLiquidity" DOUBLE PRECISION NOT NULL DEFAULT 5000,
    "shortlistSize" INTEGER NOT NULL DEFAULT 50,
    "dailyCredits" INTEGER,
    "blockedNames" TEXT[],
    "blockedNamesSet" BOOLEAN NOT NULL DEFAULT false,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NewPairSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "NewPairToken_mint_key" ON "NewPairToken"("mint");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NewPairToken_graduatedAt_idx" ON "NewPairToken"("graduatedAt" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NewPairToken_status_graduatedAt_idx" ON "NewPairToken"("status", "graduatedAt" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NewPairToken_status_score_idx" ON "NewPairToken"("status", "score" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NewPairToken_status_nextMarketAt_idx" ON "NewPairToken"("status", "nextMarketAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NewPairToken_status_nextRecheckAt_idx" ON "NewPairToken"("status", "nextRecheckAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NewPairHolderSample_tokenId_takenAt_idx" ON "NewPairHolderSample"("tokenId", "takenAt" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NewPairArchive_archivedAt_idx" ON "NewPairArchive"("archivedAt");

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'NewPairPoint_tokenId_fkey') THEN
    ALTER TABLE "NewPairPoint" ADD CONSTRAINT "NewPairPoint_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "NewPairToken"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'NewPairHolderSample_tokenId_fkey') THEN
    ALTER TABLE "NewPairHolderSample" ADD CONSTRAINT "NewPairHolderSample_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "NewPairToken"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'NewPairHolderEntry_sampleId_fkey') THEN
    ALTER TABLE "NewPairHolderEntry" ADD CONSTRAINT "NewPairHolderEntry_sampleId_fkey" FOREIGN KEY ("sampleId") REFERENCES "NewPairHolderSample"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

