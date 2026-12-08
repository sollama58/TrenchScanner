import { Prisma, prisma } from "../db.js";
import type { FilterCriteria } from "../types.js";
import type { UnknownRiskPolicy } from "../scoring/matchFilters.js";
import { walletSafetyCutsSql } from "../scoring/rugScreen.js";
import {
  GATE_INPUTS,
  gateCriteriaUncheckedOffline,
  gateInputOnsets,
  passesModelGateOnFeatures,
  unrecordedGateInputs,
} from "../curation/modelGate.js";
import { NARRATIVE_TOP_CATEGORIES } from "../curation/narrativeFeatures.js";
import { REPORTED_LABEL_RULE } from "../curation/labels.js";
import { wonUnder } from "../curation/winTarget.js";

/**
 * A filter's backtest before it is saved (the Filters tab's builder, 2026-12-08): the coins a set
 * of criteria would have caught over a recent window, and how they did. It replays the scan's
 * decision moments (CandidateOutcome "event" and "entry" rows, the same moments the models decide
 * on) through the criteria as the models' gates read them (passesModelGateOnFeatures), so it is an
 * estimate, not the live matcher: a few criteria can't be read from a stored moment (see
 * `unchecked`), and the composite-score floor reads the score stored with the moment.
 */

/** The windows the preview offers. */
export const FILTER_PREVIEW_HOURS = [24, 168] as const;
export type FilterPreviewHours = (typeof FILTER_PREVIEW_HOURS)[number];

/** Newest moments read at most; far above a normal week in one band, so it only bounds a runaway. */
export const FILTER_PREVIEW_MAX_ROWS = 60_000;

/** One token's first moment in the window that counted: its verdicts on the reported rule. */
interface Verdicts {
  won2x: boolean | null;
  hit4x: boolean | null;
  hit10x: boolean | null;
}

export interface FilterPreviewTally {
  /** Tokens counted (first moment per token). */
  tokens: number;
  /** Of those, the ones with a verdict in. */
  graded: number;
  won2x: number;
  won4x: number;
  won10x: number;
  /** Graded tokens whose 10x tier has settled: the 10x rate's denominator. */
  tenXGraded: number;
}

export interface FilterPreview {
  hours: number;
  since: string;
  /** The filter's catch: each token once, at the first moment it would have passed. */
  caught: FilterPreviewTally;
  /** Every token in the filter's market-cap range over the window, at its first moment: the bar to beat. */
  market: FilterPreviewTally;
  /** Criteria the stored moments can't answer, skipped (gateCriteriaUncheckedOffline). */
  unchecked: string[];
  /** The window held more moments than were read; the oldest are left out. */
  truncated: boolean;
}

export interface PreviewRow {
  tokenId: string;
  anchorAt: Date;
  features: Record<string, number | null>;
  score: number | null;
  hit2xIn1h: boolean | null;
  disqualified: boolean | null;
  hit4xIn1h: boolean | null;
  hit10xIn1h: boolean | null;
  fillWin: boolean | null;
}

/**
 * The stored inputs the gate reads, so the read pulls those out of each moment's vector rather
 * than the whole vector (a few hundred numbers a row).
 */
export const PREVIEW_FEATURE_KEYS: readonly string[] = [
  ...new Set([
    ...GATE_INPUTS,
    "mcapUsd",
    "ageMinutes",
    "freshTopHolderCount",
    "freshTopHoldersChecked",
    "blockZeroHeldPct",
    "nsCopycat",
    "nsEarlierSameName",
    "nsHighFlagCount",
    "hasTwitter",
    "nsXVerdictUnrelated",
    "nsTrendMatched",
    "nsLineageLateCopy",
    ...Object.keys(NARRATIVE_TOP_CATEGORIES),
  ]),
];

function emptyTally(): FilterPreviewTally {
  return { tokens: 0, graded: 0, won2x: 0, won4x: 0, won10x: 0, tenXGraded: 0 };
}

function add(t: FilterPreviewTally, v: Verdicts): void {
  t.tokens++;
  if (v.won2x === null) return;
  t.graded++;
  if (v.won2x) t.won2x++;
  if (v.hit4x === true) t.won4x++;
  // A clean winner's 10x stays open for its hour; a loss is settled at once.
  if (v.hit10x !== null || !v.won2x) {
    t.tenXGraded++;
    if (v.hit10x === true) t.won10x++;
  }
}

/** Whether a moment passes the criteria, as far as its stored inputs can tell. */
function passes(
  r: PreviewRow,
  criteria: FilterCriteria,
  gate: FilterCriteria,
  unrecorded: ReadonlySet<string>,
  policy?: UnknownRiskPolicy,
): boolean {
  if (!passesModelGateOnFeatures(r.features, gate, unrecorded, policy)) return false;
  // The composite floor reads the score stored with the moment (the gate would recompute it
  // from the whole vector, which this read doesn't load).
  if (criteria.minScore != null && (r.score === null || r.score < criteria.minScore)) return false;
  // Block 0 is a ceiling the gate doesn't carry: an unknown reading passes, as it does live.
  const b0 = r.features.blockZeroHeldPct;
  if (criteria.maxBlockZeroHeldPct != null && typeof b0 === "number" && b0 > criteria.maxBlockZeroHeldPct)
    return false;
  return true;
}

/**
 * The preview over rows already read (oldest first): each token counted once, at its first moment
 * in the window for the market, at its first passing moment for the filter.
 */
export function previewFromRows(
  rows: readonly PreviewRow[],
  criteria: FilterCriteria,
  policy?: UnknownRiskPolicy,
): Pick<FilterPreview, "caught" | "market" | "unchecked"> {
  const gate: FilterCriteria = { ...criteria, minScore: null };
  const onsets = gateInputOnsets(rows);
  const caught = emptyTally();
  const market = emptyTally();
  const seenMarket = new Set<string>();
  const seenCaught = new Set<string>();
  for (const r of rows) {
    const v: Verdicts = {
      won2x: wonUnder({ hit2xIn1h: r.hit2xIn1h, disqualified: r.disqualified, fillWin: r.fillWin }),
      hit4x: r.hit4xIn1h,
      hit10x: r.hit10xIn1h,
    };
    if (!seenMarket.has(r.tokenId)) {
      seenMarket.add(r.tokenId);
      add(market, v);
    }
    if (seenCaught.has(r.tokenId)) continue;
    if (!passes(r, criteria, gate, unrecordedGateInputs(r.anchorAt, onsets), policy)) continue;
    seenCaught.add(r.tokenId);
    add(caught, v);
  }
  return { caught, market, unchecked: gateCriteriaUncheckedOffline(criteria) };
}

/** Reads the window's moments in the criteria's market-cap band and runs the preview over them. */
export async function loadFilterPreview(
  criteria: FilterCriteria,
  hours: FilterPreviewHours,
  policy?: UnknownRiskPolicy,
): Promise<FilterPreview> {
  const since = new Date(Date.now() - hours * 3_600_000);
  const picked = Prisma.join(
    PREVIEW_FEATURE_KEYS.map((k) => Prisma.sql`${k}::text, co."features"->${k}`),
    ", ",
  );
  const raw = await prisma.$queryRaw<(Omit<PreviewRow, "features"> & { features: unknown })[]>`
    SELECT co."tokenId", co."anchorAt", jsonb_build_object(${picked}) AS features, co."score",
           co."hit2xIn1h", co."disqualified", co."hit4xIn1h", co."hit10xIn1h", co."fillWin"
      FROM "CandidateOutcome" co
     WHERE co."sampleKind" IN ('event', 'entry')
       AND co."anchorAt" >= ${since}
       AND co."labelRule" >= ${REPORTED_LABEL_RULE}
       AND (co."features"->>'mcapUsd')::float8 BETWEEN ${criteria.mcapMin} AND ${criteria.mcapMax}
       AND ${walletSafetyCutsSql(Prisma.raw('co."features"'))}
     ORDER BY co."anchorAt" DESC
     LIMIT ${FILTER_PREVIEW_MAX_ROWS}`;
  const rows: PreviewRow[] = raw.reverse().map((r) => ({
    ...r,
    features: (r.features ?? {}) as Record<string, number | null>,
  }));
  return {
    hours,
    since: since.toISOString(),
    ...previewFromRows(rows, criteria, policy),
    truncated: raw.length === FILTER_PREVIEW_MAX_ROWS,
  };
}
