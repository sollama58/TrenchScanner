-- The coin simulator's admin preview (owner pick "Admin-only preview first", 2026-12-05): the
-- trainer's hourly coinSimJob.ts stores its direct model and look-alike library here; only Admin >
-- Coin simulator reads it. A new table, so nothing is locked. Safe to re-run.
CREATE TABLE IF NOT EXISTS "CoinSimModel" (
    "id" TEXT NOT NULL,
    "trainedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rows" INTEGER NOT NULL,
    "model" JSONB NOT NULL,
    "library" BYTEA NOT NULL,
    "bytes" INTEGER NOT NULL,

    CONSTRAINT "CoinSimModel_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CoinSimModel_trainedAt_idx" ON "CoinSimModel"("trainedAt");
