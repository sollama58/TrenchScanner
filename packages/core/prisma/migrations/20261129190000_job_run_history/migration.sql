-- One row per finished run of a worker job that runs every ten minutes or less often (logging
-- review 2026-11-29, owner decision): the heartbeat keeps only the latest run, so repeat failures,
-- counts that fell to zero and runs that grow longer could not be read back. A new table; safe to
-- re-run.
CREATE TABLE IF NOT EXISTS "JobRun" (
    "id" BIGSERIAL NOT NULL,
    "job" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3) NOT NULL,
    "durationMs" INTEGER,
    "success" BOOLEAN NOT NULL,
    "error" TEXT,
    "counts" JSONB,

    CONSTRAINT "JobRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "JobRun_job_finishedAt_idx" ON "JobRun"("job", "finishedAt");
CREATE INDEX IF NOT EXISTS "JobRun_finishedAt_idx" ON "JobRun"("finishedAt");
