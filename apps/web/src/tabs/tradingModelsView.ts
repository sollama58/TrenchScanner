import {
  readLabSummary,
  type ExitRollingView,
  type LabSummaryRow,
  type StackLayerView,
  type StackSeatView,
} from "./adminEntryExitView";

/**
 * The Trading Models page's reading of GET /curated/trading-models (api's tradingModels.ts): the
 * exit model, view-only (user asks 2026-12-09). Pure, so the page's figures are worked out in one
 * tested place.
 */

/** A run's held-out summaries, as the exit model saves them. */
export interface ExitTest {
  tuned: unknown;
  learned: unknown;
  ladder: unknown;
  fdsaDefault: unknown;
}

/** GET /curated/trading-models (and /guest/trading-models). */
export interface TradingModels {
  days: number;
  exit: {
    trainedAt: string;
    trainTrades: number;
    testTrades: number;
    plansTried: number | null;
    plan: unknown;
    /** fullCut and net since 2026-12-10: absent on older API builds. */
    learner: { cut: number | null; fullCut?: number | null; net?: string } | null;
    test: ExitTest;
    rolling: ExitRollingView | null;
    seats: StackSeatView[] | null;
  } | null;
  live: {
    priced: number;
    exitReturnPct: number | null;
    compared: number;
    exitOnComparedPct: number | null;
    ladderOnComparedPct: number | null;
  };
  runs: { trainedAt: string; tuned: number | null; ladder: number | null }[];
}

/** One way of selling the held-out calls, as a bar. */
export interface SellBar {
  id: "ladder" | "rule" | "learned";
  label: string;
  note: string;
  summary: LabSummaryRow;
}

/** The newest run's ways of selling its held-out calls: the fixed ladder, the rule, the trader. */
export function sellBars(test: ExitTest): SellBar[] {
  const out: SellBar[] = [];
  const ladder = readLabSummary(test.ladder);
  const rule = readLabSummary(test.tuned);
  const learned = readLabSummary(test.learned);
  if (ladder)
    out.push({
      id: "ladder",
      label: "Fixed ladder",
      note: "The plan scores still grade on",
      summary: ladder,
    });
  if (rule)
    out.push({ id: "rule", label: "Exit model's rule", note: "The best of every rule tried", summary: rule });
  if (learned)
    out.push({
      id: "learned",
      label: "+ Learned trader",
      note: "Can sell everything early",
      summary: learned,
    });
  return out;
}

/** The figure the exit model sells at: with the learned trader when its run kept it, else the rule. */
export function exitHeadline(x: TradingModels["exit"]): {
  exit: LabSummaryRow;
  ladder: LabSummaryRow | null;
  /** exit - ladder, in percentage points; null without both. */
  lift: number | null;
  learned: boolean;
} | null {
  if (!x) return null;
  const rule = readLabSummary(x.test.tuned);
  const learned = x.learner?.cut != null ? readLabSummary(x.test.learned) : null;
  const exit = learned ?? rule;
  if (!exit) return null;
  const ladder = readLabSummary(x.test.ladder);
  const lift =
    exit.meanReturnPct !== null && ladder?.meanReturnPct != null
      ? Math.round((exit.meanReturnPct - ladder.meanReturnPct) * 10) / 10
      : null;
  return { exit, ladder, lift, learned: learned !== null };
}

/** The bars' shared scale: the largest return either way, at least 5%. */
export function barSpan(values: readonly (number | null)[]): number {
  return Math.max(5, ...values.map((v) => Math.abs(v ?? 0)));
}

/** One value as a bar centred on break-even: `left` and `width` in percent of the track. */
export function centredBar(v: number | null, span: number): { left: number; width: number; loss: boolean } {
  const x = v ?? 0;
  const half = (Math.min(Math.abs(x), span) / span) * 50;
  return { left: x < 0 ? 50 - half : 50, width: half, loss: x < 0 };
}

/** One alert model's calls, each bought at its own alert, on the ladder and on the exit model. */
export interface SeatRow {
  seat: string;
  name: string;
  calls: number;
  ladder: number | null;
  exit: number | null;
  exitHalfWidth: number | null;
  /** exit - ladder, in percentage points. */
  lift: number | null;
}

const layerOf = (layers: readonly StackLayerView[], name: StackLayerView["name"]) =>
  layers.find((l) => l.name === name) ?? null;

/** The seat table, best exit-model return first (models with none last). */
export function seatRows(seats: readonly StackSeatView[] | null | undefined): SeatRow[] {
  if (!Array.isArray(seats)) return [];
  return seats
    .map((s) => {
      const ladder = layerOf(s.layers, "baseline")?.meanReturnPct ?? null;
      const exit = layerOf(s.layers, "exit");
      const value = exit?.meanReturnPct ?? null;
      return {
        seat: s.seat,
        name: s.name ?? s.seat,
        calls: s.calls,
        ladder,
        exit: value,
        exitHalfWidth: exit?.returnHalfWidthPct ?? null,
        lift: value !== null && ladder !== null ? Math.round((value - ladder) * 10) / 10 : null,
      };
    })
    .sort((a, b) => (b.exit ?? -Infinity) - (a.exit ?? -Infinity) || b.calls - a.calls);
}

/** "+5.2 pts" / "-1.0 pts" / "–". */
export function ptsText(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  return `${v > 0 ? "+" : ""}${v.toFixed(1)} pts`;
}
