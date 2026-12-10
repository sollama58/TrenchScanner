-- The entry model was removed on 2026-12-09 (20261209060000_retire_entry_timer deleted its heartbeat
-- rows). The worker instance still running the old build wrote 'entry-timer' once more at 06:04 UTC,
-- after that migration and before the deploy replaced it, so the row came back and has read as a
-- stale, failing job since (diagnostics: "job entry-timer is stale", 2026-12-10). No build writes
-- these jobs now, so deleting them again is final. Safe to re-run.
DELETE FROM "SystemHeartbeat" WHERE "job" IN ('entry-timer', 'entry-timer-training');
