-- The entry timer, in shadow (owner decision 2026-12-08, "Separate entry model, shadow first";
-- core's curation/entryTimer.ts): its fitted models and each called coin's checkpoints, decision
-- and grade. New tables only; safe to re-run.

-- The foreign key takes a brief lock on Token (busy): give up rather than queue behind a long query.
SET LOCAL lock_timeout = '5s';

-- CreateTable
CREATE TABLE IF NOT EXISTS "EntryTimerModel" (
    "id" TEXT NOT NULL,
    "trainedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "coins" INTEGER NOT NULL,
    "rows" INTEGER NOT NULL,
    "threshold" DOUBLE PRECISION NOT NULL,
    "params" JSONB NOT NULL,
    "exam" JSONB NOT NULL,

    CONSTRAINT "EntryTimerModel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "EntryTimerCall" (
    "id" TEXT NOT NULL,
    "tokenId" TEXT NOT NULL,
    "curatedAlertId" TEXT,
    "mint" TEXT NOT NULL,
    "alertAt" TIMESTAMP(3) NOT NULL,
    "modelId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "scores" JSONB NOT NULL DEFAULT '[]',
    "buySec" INTEGER,
    "buyPrice" DOUBLE PRECISION,
    "decidedAt" TIMESTAMP(3),
    "gradedAt" TIMESTAMP(3),
    "won" BOOLEAN,
    "returnPct" DOUBLE PRECISION,
    "exit" TEXT,
    "baseWon" BOOLEAN,
    "baseReturnPct" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EntryTimerCall_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EntryTimerModel_trainedAt_idx" ON "EntryTimerModel"("trainedAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "EntryTimerCall_tokenId_key" ON "EntryTimerCall"("tokenId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EntryTimerCall_alertAt_idx" ON "EntryTimerCall"("alertAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EntryTimerCall_status_alertAt_idx" ON "EntryTimerCall"("status", "alertAt");

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EntryTimerCall_tokenId_fkey') THEN
    ALTER TABLE "EntryTimerCall" ADD CONSTRAINT "EntryTimerCall_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "Token"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

