-- Rule-3 rows whose label-window peak reached 1000x their anchor are not graded (owner decision
-- 2026-12-08; UNCORROBORATED_PEAK_MAX_MULTIPLE in packages/core/src/curation/labels.ts). The
-- watcher now closes such a row ungraded. This retires the ones it already graded the same way:
-- three event rows at the time of writing (10-19, 12-02, 12-04), read 2,200x to 13,000x off a bad
-- anchor and counted as wins. Rows a curated alert or a user filter's match copied a verdict from
-- keep it (the published copy and its row must agree); none matched when this was written.
-- The grade they had is kept in VoidedOutcomeGrade (see its comment in schema.prisma for the undo).
-- Safe to re-run: the backup keeps the first copy, and the UPDATE only touches rows still graded.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "VoidedOutcomeGrade" (
    "outcomeId" TEXT NOT NULL,
    "previous" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "voidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VoidedOutcomeGrade_pkey" PRIMARY KEY ("outcomeId")
);

INSERT INTO "VoidedOutcomeGrade" ("outcomeId", "previous", "reason")
SELECT o.id,
       jsonb_build_object(
         'finalizedAt', o."finalizedAt",
         'finalized24hAt', o."finalized24hAt",
         'extended24h', o."extended24h",
         'peak1hReturnPct', o."peak1hReturnPct",
         'maxDrawdown1hPct', o."maxDrawdown1hPct",
         'hit2xIn15m', o."hit2xIn15m",
         'hit2xIn1h', o."hit2xIn1h",
         'hit4xIn1h', o."hit4xIn1h",
         'hit10xIn1h', o."hit10xIn1h",
         'disqualified', o."disqualified",
         'labelValue', o."labelValue",
         'simReturnPct', o."simReturnPct",
         'openReturnPct', o."openReturnPct",
         'fillWin', o."fillWin",
         'fillReturnPct', o."fillReturnPct",
         'peak24hReturnPct', o."peak24hReturnPct",
         'runPeakMinutes', o."runPeakMinutes"
       ),
       'uncorroborated-peak'
FROM "CandidateOutcome" o
WHERE o."labelRule" = 3
  AND o."finalizedAt" IS NOT NULL
  AND o."anchorPriceUsd" > 0
  AND o."peak1hPriceUsd" >= o."anchorPriceUsd" * 1000
  AND o."sampleKind" <> 'match'
  AND NOT EXISTS (SELECT 1 FROM "CuratedAlert" a WHERE a."candidateOutcomeId" = o.id)
ON CONFLICT ("outcomeId") DO NOTHING;

UPDATE "CandidateOutcome" o
SET "finalizedAt" = NULL,
    "finalized24hAt" = COALESCE(o."finalized24hAt", CURRENT_TIMESTAMP),
    "extended24h" = false,
    "peak1hReturnPct" = NULL,
    "maxDrawdown1hPct" = NULL,
    "hit2xIn15m" = NULL,
    "hit2xIn1h" = NULL,
    "hit4xIn1h" = NULL,
    "hit10xIn1h" = NULL,
    "disqualified" = NULL,
    "labelValue" = NULL,
    "simReturnPct" = NULL,
    "openReturnPct" = NULL,
    "fillWin" = NULL,
    "fillReturnPct" = NULL,
    "peak24hReturnPct" = NULL,
    "runPeakMinutes" = NULL
FROM "VoidedOutcomeGrade" v
WHERE v."outcomeId" = o.id
  AND v."reason" = 'uncorroborated-peak'
  AND o."finalizedAt" IS NOT NULL;
