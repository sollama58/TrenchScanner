-- The exit model's runs (user ask 2026-12-08, "Build a full stack of entry and exit models"; worker's
-- jobs/fdsaExitLabJob.ts): each exit lab run's tuned rule, the learned trader riding on it and the
-- run's exam, saved instead of living only in the heartbeat's meta. New table only; safe to re-run.

-- CreateTable
CREATE TABLE IF NOT EXISTS "ExitModel" (
    "id" TEXT NOT NULL,
    "trainedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "trainTrades" INTEGER NOT NULL,
    "testTrades" INTEGER NOT NULL,
    "testFrom" TIMESTAMP(3),
    "plan" JSONB NOT NULL,
    "learnerCut" DOUBLE PRECISION,
    "learner" JSONB,
    "exam" JSONB NOT NULL,

    CONSTRAINT "ExitModel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ExitModel_trainedAt_idx" ON "ExitModel"("trainedAt");
