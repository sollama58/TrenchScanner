-- One row per running process (api, scanner, trainer, trader), written every minute with its
-- memory and event-loop stalls (diagnostics API, 2026-12-03): SystemHeartbeat is per job and says
-- nothing about the process that runs them, so a worker creeping toward its memory limit could
-- only be seen in Render's own graphs. A new table; safe to re-run.
CREATE TABLE IF NOT EXISTS "ProcessHeartbeat" (
    "process" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "rssMb" INTEGER NOT NULL,
    "heapUsedMb" INTEGER NOT NULL,
    "heapTotalMb" INTEGER NOT NULL,
    "externalMb" INTEGER NOT NULL,
    "peakRssMb" INTEGER NOT NULL,
    "loopStalls" INTEGER NOT NULL DEFAULT 0,
    "worstStallMs" INTEGER,

    CONSTRAINT "ProcessHeartbeat_pkey" PRIMARY KEY ("process")
);

CREATE INDEX IF NOT EXISTS "ProcessHeartbeat_updatedAt_idx" ON "ProcessHeartbeat"("updatedAt");
