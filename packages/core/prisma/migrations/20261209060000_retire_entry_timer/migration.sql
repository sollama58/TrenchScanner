-- The entry model is removed (owner decision 2026-12-09, "Remove it entirely"): its shadow watch and
-- its fit no longer run, so their heartbeat rows would read as stale jobs forever. Its tables
-- (EntryTimerModel, EntryTimerCall) stay as they are, with nothing new written to them.
DELETE FROM "SystemHeartbeat" WHERE "job" IN ('entry-timer', 'entry-timer-training');
