-- Profit (CuratedAlert.exitReturnPct) is priced on the exit model's tuned rule alone since #1468
-- (user pick 2026-12-10, "Keep tuned plan as the pricer"). Before that build, a call served by an
-- exit model whose learned trader had a cut was priced with the trader's sell-everything call on
-- top of the rule: the runs from 2026-12-09 13:39 UTC on had one (cuts 0.8, 0.8, 0.75), so Profit
-- mixed two sellers. Clearing those calls' prices lets worker jobs/alertExitPricing.ts price them
-- again on the rule (all are inside its 7-day lookback). Calls priced after the new build was live
-- (the old worker had stopped by 21:45 UTC) are left as they are, so this is safe to re-run.
SET LOCAL lock_timeout = '5s';
UPDATE "CuratedAlert"
SET "exitPricedAt" = NULL, "exitReturnPct" = NULL
WHERE "exitReturnPct" IS NOT NULL
  AND "exitPricedAt" < TIMESTAMP '2026-12-10 21:45:00'
  AND "createdAt" >= (
    SELECT min("trainedAt") FROM "ExitModel"
    WHERE "learnerCut" IS NOT NULL AND "trainedAt" < TIMESTAMP '2026-12-10 21:13:00'
  );
