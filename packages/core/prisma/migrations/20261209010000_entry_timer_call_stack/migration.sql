-- Shadow exits on live calls (user ask 2026-12-08, "Build a full stack of entry and exit models";
-- worker's jobs/entryTimerJob.ts): when a call is graded, each layer of the stack (16 s or the
-- timer's buy, sold on the bot's ladder or on the newest exit model) is replayed on its own tape
-- and kept here, with the exit model it used. Nullable columns on a small table; safe to re-run.

SET LOCAL lock_timeout = '5s';

ALTER TABLE "EntryTimerCall" ADD COLUMN IF NOT EXISTS "exitModelId" TEXT;
ALTER TABLE "EntryTimerCall" ADD COLUMN IF NOT EXISTS "stack" JSONB;
