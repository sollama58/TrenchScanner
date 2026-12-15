// Rebuilds the trainer's event-row set from the outcomes export, using the repo's own functions
// (read only; imported from /home/user/TrenchScanner source). Mirrors loadRowsOfKind in
// apps/worker/src/jobs/curatorTrainingJob.ts:1587-1770 for sampleKind "event":
//   finalized, SQL age cap (<= MAX_EVENT_AGE_MINUTES), outage taint (dataOutages.ts:229),
//   trainingGradeOf (re-implemented below from curatorTrainingJob.ts:1488-1535), trainsOnLabelRule,
//   isPreFeeWalletStonksRow, maskKnownBadInputs, maskTokenSageXReuseLoss, passesWalletSafetyCuts,
//   withLaunchAge (no Token.launchedAt in the export: passed null), withoutPreCanonicalPairAge,
//   the rule-3 freshGapPct check, applyClockFeatures, isDecisionRow.
// Usage: tsx prep_rows.mts <outcomes.jsonl.gz> <out.jsonl>
import { createReadStream, createWriteStream } from "node:fs";
import { createGunzip } from "node:zlib";
import { createInterface } from "node:readline";
import {
  maskKnownBadInputs,
  maskTokenSageXReuseLoss,
  withLaunchAge,
  withoutPreCanonicalPairAge,
  isPreFeeWalletStonksRow,
} from "/home/user/TrenchScanner/packages/core/src/curation/features.ts";
import { applyClockFeatures } from "/home/user/TrenchScanner/packages/core/src/curation/clockFeatures.ts";
import { passesWalletSafetyCuts } from "/home/user/TrenchScanner/packages/core/src/scoring/rugScreen.ts";
import { isDecisionRow } from "/home/user/TrenchScanner/packages/core/src/curation/trainer.ts";
import {
  trainsOnLabelRule,
  FRESH_ANCHOR_LABEL_RULE,
} from "/home/user/TrenchScanner/packages/core/src/curation/labels.ts";
import { MAX_EVENT_AGE_MINUTES } from "/home/user/TrenchScanner/packages/core/src/curation/curator.ts";

const [, , inPath, outPath] = process.argv;
if (!inPath || !outPath) throw new Error("usage: prep_rows.mts in.jsonl.gz out.jsonl");

// /health/worker dataOutages, saved 2026-12-15 (raw/healthworker_20261215T172535Z.json). Older
// outages (before 12-01) are not listed there and are not applied.
const OUTAGES = [
  ["2026-12-13T17:30:00.000Z", "2026-12-14T07:00:00.000Z"],
  ["2026-12-12T04:30:22.912Z", "2026-12-12T15:19:14.749Z"],
].map(([a, b]) => [Date.parse(a!), Date.parse(b!)] as const);
const OUTAGE_ROW_LOOKBACK_MAX_MINUTES = 180; // dataOutages.ts:66
const OUTAGE_ROW_LABEL_MS = 60 * 60_000; // dataOutages.ts:72
function taints(anchorMs: number, age: number | null): boolean {
  const a =
    typeof age === "number" && Number.isFinite(age) && age >= 0
      ? Math.min(age, OUTAGE_ROW_LOOKBACK_MAX_MINUTES)
      : OUTAGE_ROW_LOOKBACK_MAX_MINUTES;
  const lo = anchorMs - a * 60_000;
  const hi = anchorMs + OUTAGE_ROW_LABEL_MS;
  return OUTAGES.some(([s, e]) => lo < e && hi > s);
}

function freshGapDefinesAnchor(gapPct: unknown, anchorMcapUsd: number, bases: unknown[]): boolean {
  if (typeof gapPct !== "number" || !Number.isFinite(gapPct) || !(anchorMcapUsd > 0)) return false;
  const ratio = 1 + gapPct / 100;
  if (!(ratio > 0)) return false;
  return bases.some(
    (b) => typeof b === "number" && b > 0 && Math.abs(b * ratio - anchorMcapUsd) / anchorMcapUsd <= 1e-4,
  );
}

type Raw = Record<string, any>;
function trainingGradeOf(r: Raw): Raw {
  const g = r.rule4Grade;
  const born4 = r.labelRule === FRESH_ANCHOR_LABEL_RULE;
  if ((r.labelRule !== 3 && !born4) || g === null || typeof g !== "object") return r;
  if (typeof g.labelValue !== "number" || typeof g.anchorPriceUsd !== "number") return r;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const anchorMcap = num(g.anchorMcapUsd) ?? r.anchorMcapUsd;
  return {
    ...r,
    labelRule: FRESH_ANCHOR_LABEL_RULE,
    labelValue: g.labelValue,
    anchorMcapUsd: anchorMcap,
    hit2xIn15m: g.hit2xIn15m,
    features: born4
      ? r.features
      : {
          ...r.features,
          freshGapPct: freshGapDefinesAnchor(num(g.freshGapPct), anchorMcap, [
            r.features?.mcapUsd,
            r.anchorMcapUsd,
          ])
            ? num(g.freshGapPct)
            : null,
        },
  };
}

const out = createWriteStream(outPath);
const counts: Record<string, number> = {};
const bump = (k: string) => (counts[k] = (counts[k] ?? 0) + 1);
const rl = createInterface({ input: createReadStream(inPath).pipe(createGunzip()), crlfDelay: Infinity });
for await (const line of rl) {
  if (!line) continue;
  const loaded = JSON.parse(line) as Raw;
  if (loaded.sampleKind !== "event") continue;
  bump("event");
  const anchorAt = new Date(loaded.anchorAt);
  const rawFeatures = (loaded.features ?? {}) as Record<string, number | null>;
  const base = {
    id: loaded.id,
    tokenId: loaded.tokenId,
    anchorAt: loaded.anchorAt,
    score: loaded.score,
    seatScores: loaded.seatScores,
    curveTapeCoveredMs: loaded.curveTapeCoveredMs,
    rawFeatures,
  };
  const emit = (keep: boolean, reason: string, extra: Record<string, unknown> = {}) => {
    bump(reason);
    out.write(JSON.stringify({ ...base, keep, reason, ...extra }) + "\n");
  };
  if (loaded.finalizedAt === null) {
    emit(false, "not-finalized");
    continue;
  }
  const age = typeof rawFeatures.ageMinutes === "number" ? rawFeatures.ageMinutes : 0;
  if (age > MAX_EVENT_AGE_MINUTES) {
    emit(false, "age-cap");
    continue;
  }
  const labelOf = (r: Raw) => ({
    labelValue: r.labelValue ?? 0,
    labelRule: r.labelRule,
    hit2xIn15m: r.hit2xIn15m,
  });
  if (
    taints(anchorAt.getTime(), typeof rawFeatures.ageMinutes === "number" ? rawFeatures.ageMinutes : null)
  ) {
    emit(false, "outage", labelOf(loaded));
    continue;
  }
  const r = trainingGradeOf(loaded);
  if (!trainsOnLabelRule(r.labelRule, false)) {
    emit(false, "label-rule", labelOf(r));
    continue;
  }
  if (isPreFeeWalletStonksRow(anchorAt, r.features)) {
    emit(false, "stonks-pre-fee", labelOf(r));
    continue;
  }
  const stored = { ...(r.features as Record<string, number | null>) };
  const masked = maskTokenSageXReuseLoss(
    anchorAt,
    maskKnownBadInputs(anchorAt, stored, "event"),
    null as any,
  );
  if (!passesWalletSafetyCuts(masked)) {
    emit(false, "safety-cut", labelOf(r));
    continue;
  }
  const launched = withLaunchAge(anchorAt, masked, null);
  if (launched === null) {
    emit(false, "launch-age-unknown", labelOf(r));
    continue;
  }
  const dated = withoutPreCanonicalPairAge(anchorAt, launched) as Record<string, number | null>;
  if (loaded.rule3Grade !== null && dated.freshGapPct !== undefined) {
    const old = loaded.rule3Grade as Record<string, unknown>;
    const oldAnchor = typeof old.anchorMcapUsd === "number" ? old.anchorMcapUsd : null;
    if (!freshGapDefinesAnchor(dated.freshGapPct, r.anchorMcapUsd, [dated.mcapUsd, oldAnchor]))
      dated.freshGapPct = null;
  }
  const features = applyClockFeatures(dated, r.anchorMcapUsd);
  const row = {
    anchorAt,
    features,
    sampleKind: "event",
    labelValue: r.labelValue ?? 0,
    anchorPriceUsd: 0,
    anchorMcapUsd: r.anchorMcapUsd,
  };
  if (!isDecisionRow(row as any)) {
    emit(false, "decision-pregate", labelOf(r));
    continue;
  }
  emit(true, "kept", { ...labelOf(r), features });
}
out.end();
console.error(JSON.stringify(counts));
