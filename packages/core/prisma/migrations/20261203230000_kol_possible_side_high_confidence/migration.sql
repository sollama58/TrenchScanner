-- High-confidence Probable Side labels (user ask 2026-12-03): a label with 25+ shared coins or a
-- transfer tie (core's isHighConfidenceSide) is never dropped for age, and keeps its KOL on the
-- roster. KolPossibleSide is small (one row per labeled wallet and KOL). Safe to re-run.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "KolPossibleSide" ADD COLUMN IF NOT EXISTS "highConfidence" BOOLEAN NOT NULL DEFAULT false;

-- The labels held today, by the figures they carry.
UPDATE "KolPossibleSide"
SET "highConfidence" = true
WHERE NOT "highConfidence" AND ("shared" >= 25 OR "transfers" > 0);
