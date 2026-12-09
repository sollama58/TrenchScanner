import type {
  EntrySide,
  EntryTimerExam,
  ExitRollingView,
  StackExamView,
  StackLayerView,
  StackSeatView,
} from "./adminEntryExitView";

/**
 * The Trading Models page's reading of GET /curated/trading-models (api's tradingModels.ts): the
 * entry timer and the exit model, view-only (user ask 2026-12-09). Pure, so the page's figures are
 * worked out in one tested place.
 */

/** GET /curated/trading-models (and /guest/trading-models). */
export interface TradingModels {
  days: number;
  entry: {
    model: { trainedAt: string; coins: number; exam: Partial<EntryTimerExam> | null } | null;
    live: {
      graded: number;
      allAtAlert: EntrySide;
      timerBuys: EntrySide;
      timerSkipsAtAlert: EntrySide;
      buysBySec: Record<string, number>;
    };
    liveStack: { calls: number; layers: StackLayerView[] } | null;
  };
  exit: {
    trainedAt: string;
    trainTrades: number;
    testTrades: number;
    plansTried: number | null;
    plan: unknown;
    learner: { cut: number | null } | null;
    test: { tuned: unknown; learned: unknown; ladder: unknown; fdsaDefault: unknown };
    stack: StackExamView | null;
    rolling: ExitRollingView | null;
    seats: StackSeatView[] | null;
  } | null;
  runs: { trainedAt: string; tuned: number | null; ladder: number | null }[];
}

const layerOf = (layers: readonly StackLayerView[] | null | undefined, name: StackLayerView["name"]) =>
  layers?.find((l) => l.name === name) ?? null;

/** The stack's headline: the full stack against the ladder on the same held-out calls. */
export function stackHeadline(stack: StackExamView | null | undefined): {
  stack: StackLayerView;
  ladder: StackLayerView;
  /** Full stack minus ladder, in percentage points; null when either has no trades. */
  lift: number | null;
} | null {
  const full = layerOf(stack?.layers, "stack");
  const ladder = layerOf(stack?.layers, "baseline");
  if (!full || !ladder) return null;
  const lift =
    full.meanReturnPct !== null && ladder.meanReturnPct !== null
      ? Math.round((full.meanReturnPct - ladder.meanReturnPct) * 10) / 10
      : null;
  return { stack: full, ladder, lift };
}

/** One layer as a bar centred on break-even: `left` and `width` in percent of the track. */
export interface LayerBar {
  layer: StackLayerView;
  left: number;
  width: number;
  loss: boolean;
}

/** The layers as bars on one scale (the largest return either way reaches the track's edge). */
export function layerBars(layers: readonly StackLayerView[] | null | undefined): LayerBar[] {
  if (!layers || layers.length === 0) return [];
  const span = Math.max(5, ...layers.map((l) => Math.abs(l.meanReturnPct ?? 0)));
  return layers.map((layer) => {
    const v = layer.meanReturnPct ?? 0;
    const half = (Math.abs(v) / span) * 50;
    return { layer, left: v < 0 ? 50 - half : 50, width: half, loss: v < 0 };
  });
}

/** One alert model's calls on the ladder and on the stack. */
export interface SeatRow {
  seat: string;
  name: string;
  calls: number;
  ladder: number | null;
  stack: number | null;
  stackHalfWidth: number | null;
  stackTrades: number;
  /** stack - ladder, in percentage points. */
  lift: number | null;
}

/** The seat table, best stack return first (models with no stack trade last). */
export function seatRows(seats: readonly StackSeatView[] | null | undefined): SeatRow[] {
  if (!Array.isArray(seats)) return [];
  return seats
    .map((s) => {
      const ladder = layerOf(s.layers, "baseline")?.meanReturnPct ?? null;
      const full = layerOf(s.layers, "stack");
      const stack = full?.meanReturnPct ?? null;
      return {
        seat: s.seat,
        name: s.name ?? s.seat,
        calls: s.calls,
        ladder,
        stack,
        stackHalfWidth: full?.returnHalfWidthPct ?? null,
        stackTrades: full?.trades ?? 0,
        lift: stack !== null && ladder !== null ? Math.round((stack - ladder) * 10) / 10 : null,
      };
    })
    .sort((a, b) => (b.stack ?? -Infinity) - (a.stack ?? -Infinity) || b.calls - a.calls);
}

/** The entry model's exam in a line's figures: every call at the alert against its buys. */
export function entryExamFigures(exam: Partial<EntryTimerExam> | null | undefined): {
  coins: number;
  buys: number;
  buyShare: number | null;
  baseReturnPct: number | null;
  buyReturnPct: number | null;
} | null {
  if (!exam || typeof exam.coins !== "number") return null;
  const buys = exam.buys ?? 0;
  return {
    coins: exam.coins,
    buys,
    buyShare: exam.coins > 0 ? buys / exam.coins : null,
    baseReturnPct: exam.coins > 0 ? (exam.baseReturnPct ?? null) : null,
    buyReturnPct: buys > 0 ? (exam.buyReturnPct ?? null) : null,
  };
}

/** "+5.2 pts" / "-1.0 pts" / "–". */
export function ptsText(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  return `${v > 0 ? "+" : ""}${v.toFixed(1)} pts`;
}
