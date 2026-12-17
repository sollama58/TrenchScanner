-- The exit roster style a paper position was opened on (core's fdsa/exitStyle.ts; user pick
-- 2026-12-10), null when it runs Claude's plan. FdsaPosition is small; the timeout guards anyway.
SET LOCAL lock_timeout = '5s';
ALTER TABLE "FdsaPosition" ADD COLUMN IF NOT EXISTS "exitStyle" TEXT;
