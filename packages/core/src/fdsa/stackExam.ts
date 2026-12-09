/**
 * The stack exam (user decisions 2026-12-08, project thread "Build a full stack of entry and exit
 * models": "Timing after a seat calls" and "Net return, hit rate beside"): one yardstick for the
 * entry and exit models together. On the same called coins, it runs each layer of the stack as a
 * trade, entry and exit both, and reports every layer the same way: net return a trade after the
 * fill and sale penalties, with the goal hit rate beside it.
 *
 * The layers, so each model's share of the result shows on its own:
 *   - baseline: every call bought at the alert, sold on the bot's ladder (EXIT_PLAN);
 *   - entry:    only the calls the entry timer buys, at its checkpoint, sold on the ladder;
 *   - exit:     every call at the alert, sold on the exit model (the tuned rule, and the learned trader
 *               on it when there is one);
 *   - stack:    the entry timer's buys, sold on the exit model.
 *
 * The hit rate is the project's goal metric from what the trade paid: the price reaches
 * WIN_MULTIPLE x the fill (1% over the price) within WIN_WINDOW_MINUTES of the alert, before it
 * falls to DISQUALIFYING_DRAWDOWN_FRACTION of the fill. It depends on the entry only; the return
 * is where the exit shows.
 *
 * The trades replay over the recorded price paths through the exit lab (exitLab.ts), so the desk's
 * own per-tick decision runs every exit. The entry timer scores each coin from its own series
 * (entryTimer.ts, the same fold of the same path), nothing later than each checkpoint. Both models
 * are fitted on the earlier coins and graded on the later ones, like the exit lab's own pick: the
 * served entry timer (EntryTimerModel) was fitted on every recent coin, so the exam fits its own.
 * Pure.
 */
import {
  ENTRY_TIMER_CHECKPOINTS_SEC,
  ENTRY_TIMER_MIN_COINS,
  entrySeries,
  entryTimerDecision,
  entryTimerFeatures,
  fitEntryTimerRows,
  scoreEntryTimer,
  type EntrySeries,
  type EntryTimerParams,
} from "../curation/entryTimer.js";
import { wilsonBounds } from "../wilson.js";
import type { FdsaExitPlan } from "./exitPlan.js";
import { replayExitPlan, type LabFrictions, type LabTrade } from "./exitLab.js";
import { replayLearned, type LearnedTrader } from "./learnedTrader.js";
import { entryExitCheckpoints, entryExitRows, goalHitFrom, type ExitSeller } from "./entryOnExit.js";

export { goalHitFrom };

const Z95 = 1.96;

export type StackLayerName = "baseline" | "entry" | "exit" | "stack";

export interface StackLayer {
  name: StackLayerName;
  /** Coins the layer bought and could replay. */
  trades: number;
  /** Coins in the exam the layer's entry passed on. */
  skipped: number;
  /** Goal hit rate from the fill, with its 95% Wilson range. */
  hitRate: number | null;
  hitLower: number | null;
  hitUpper: number | null;
  meanReturnPct: number | null;
  /** 95% interval half-width of the mean return. */
  returnHalfWidthPct: number | null;
  /** Summed return over every coin in the exam, a skip counting 0: what the layer made in all. */
  totalReturnPct: number;
}

export interface StackExam {
  /** Coins examined: those with an entry series and a replayable path. */
  coins: number;
  /** Whether the entry timer and the learned trader took part (else their layers fall back). */
  entryModel: boolean;
  learnedTrader: boolean;
  layers: StackLayer[];
}

/**
 * A lab trade as the entry timer's series: its pre-alert seconds and its path, on the trade's own
 * price scale (the timer's inputs are ratios, so the scale doesn't matter). Null when the timer
 * couldn't score it (no price by its first checkpoint).
 */
export function entrySeriesOfTrade(trade: LabTrade): EntrySeries | null {
  const alertMs = trade.alertAt.getTime();
  const seconds = [...(trade.pre ?? []), ...trade.points].map((p) => ({
    at: alertMs + p.sec * 1_000,
    price: p.rel,
    netSol: p.netSol ?? 0,
    changes: p.changes ?? 1,
  }));
  const last = trade.points[trade.points.length - 1]?.sec ?? 0;
  const covered = Math.max(last, trade.coveredSec ?? last);
  return entrySeries(seconds, alertMs, alertMs + covered * 1_000);
}

/**
 * An entry timer fitted on `trades` (the exam's earlier coins), labelled by what a buy at each
 * checkpoint returns sold on `seller` (entryOnExit.ts), each coin folded to its checkpoints and its
 * series dropped. Null under ENTRY_TIMER_MIN_COINS.
 */
export async function fitStackEntryTimer(
  trades: readonly LabTrade[],
  seller: ExitSeller,
  fr: LabFrictions,
): Promise<EntryTimerParams | null> {
  const rows = [];
  let coins = 0;
  for (const trade of trades) {
    const series = entrySeriesOfTrade(trade);
    if (!series) continue;
    const checkpoints = entryExitCheckpoints(trade, series, seller, fr);
    if (checkpoints.length === 0) continue;
    coins += 1;
    rows.push(...entryExitRows({ tokenId: trade.id, alertAt: trade.alertAt, checkpoints }));
  }
  if (coins < ENTRY_TIMER_MIN_COINS || rows.length === 0) return null;
  return fitEntryTimerRows(rows);
}

/** The entry timer's buy for a coin: the checkpoint it buys at, or null for a skip. */
export function stackEntrySec(params: EntryTimerParams, series: EntrySeries): number | null {
  const scores = ENTRY_TIMER_CHECKPOINTS_SEC.filter((sec) => sec <= series.coveredSec).map((sec) => ({
    sec,
    score: scoreEntryTimer(params, entryTimerFeatures(series, sec)),
  }));
  const d = entryTimerDecision(scores, params.threshold);
  return d?.decision === "buy" ? d.sec : null;
}

/** One layer's figures from its trades' outcomes; `coins` is the exam's pool (skips are the rest). */
export function summarizeStackLayer(
  name: StackLayerName,
  coins: number,
  results: readonly { returnPct: number; hit: boolean | null }[],
): StackLayer {
  const n = results.length;
  const graded = results.filter((r) => r.hit !== null);
  const wins = graded.filter((r) => r.hit).length;
  const round = (v: number, dp: number) => Number(v.toFixed(dp));
  const total = results.reduce((s, r) => s + r.returnPct, 0);
  const mean = n > 0 ? total / n : null;
  const sd =
    mean !== null && n > 1
      ? Math.sqrt(results.reduce((s, r) => s + (r.returnPct - mean) ** 2, 0) / (n - 1))
      : null;
  const bounds = graded.length > 0 ? wilsonBounds(wins, graded.length, Z95) : null;
  return {
    name,
    trades: n,
    skipped: coins - n,
    hitRate: graded.length > 0 ? round(wins / graded.length, 3) : null,
    hitLower: bounds ? round(bounds.lower, 3) : null,
    hitUpper: bounds ? round(bounds.upper, 3) : null,
    meanReturnPct: mean === null ? null : round(mean, 2),
    returnHalfWidthPct: sd === null ? null : round((Z95 * sd) / Math.sqrt(n), 2),
    totalReturnPct: round(total, 1),
  };
}

/**
 * Runs the four layers over `trades` (the exam's later coins: neither model was fitted on them). `entry` null (no fitted timer) leaves the entry layers out;
 * `learned` null runs the exit model's rule alone.
 */
export function examStack(
  trades: readonly LabTrade[],
  opts: {
    entry: EntryTimerParams | null;
    ladder: FdsaExitPlan;
    exitPlan: FdsaExitPlan;
    learned: LearnedTrader | null;
    frictions: LabFrictions;
  },
): StackExam {
  const fr = opts.frictions;
  const firstSec = fr.entryDelaySec;
  const exitModel = (trade: LabTrade, f: LabFrictions) =>
    opts.learned ? replayLearned(opts.learned, trade, f) : replayExitPlan(trade, opts.exitPlan, f);

  // Only coins every layer can trade from the alert, so the layers share one population.
  const pool: { trade: LabTrade; entrySec: number | null }[] = [];
  for (const trade of trades) {
    const series = entrySeriesOfTrade(trade);
    if (!series || !replayExitPlan(trade, opts.ladder, fr)) continue;
    pool.push({ trade, entrySec: opts.entry ? stackEntrySec(opts.entry, series) : null });
  }

  const run = (useTimer: boolean, sell: (t: LabTrade, f: LabFrictions) => { returnPct: number } | null) => {
    const out: { returnPct: number; hit: boolean | null }[] = [];
    for (const { trade, entrySec } of pool) {
      const sec = useTimer ? entrySec : firstSec;
      if (sec === null) continue;
      const f = { ...fr, entryDelaySec: sec };
      const r = sell(trade, f);
      if (!r) continue;
      out.push({ returnPct: r.returnPct, hit: goalHitFrom(trade, sec, fr.fillPenaltyPct) });
    }
    return out;
  };
  const ladder = (t: LabTrade, f: LabFrictions) => replayExitPlan(t, opts.ladder, f);

  const layers = [summarizeStackLayer("baseline", pool.length, run(false, ladder))];
  if (opts.entry) layers.push(summarizeStackLayer("entry", pool.length, run(true, ladder)));
  layers.push(summarizeStackLayer("exit", pool.length, run(false, exitModel)));
  if (opts.entry) layers.push(summarizeStackLayer("stack", pool.length, run(true, exitModel)));
  return {
    coins: pool.length,
    entryModel: opts.entry !== null,
    learnedTrader: opts.learned !== null,
    layers,
  };
}

/** One trade's result under a layer: net return and the goal hit from its fill. */
export interface StackOutcome {
  returnPct: number;
  hit: boolean | null;
  /** How the position closed (exitLab.ts LabExitReason). */
  reason: string;
}

/** Every layer's trade for one live call, as the scanner's shadow grades it (entryTimerJob.ts). */
export interface StackCallOutcomes {
  /** Bought at the alert, sold on the ladder / on the exit model. */
  baseline: StackOutcome | null;
  exit: StackOutcome | null;
  /** Bought at the entry timer's checkpoint (null for a skip), sold on the ladder / the exit model. */
  entry: StackOutcome | null;
  stack: StackOutcome | null;
}

/**
 * One call's four layers (user ask 2026-12-08: shadow exits on live calls). `buySec` is the
 * entry timer's live buy, null for a skip. The same replay as the exam, on the call's own tape.
 */
export function stackCallOutcomes(
  trade: LabTrade,
  buySec: number | null,
  opts: {
    ladder: FdsaExitPlan;
    exitPlan: FdsaExitPlan;
    learned: LearnedTrader | null;
    frictions: LabFrictions;
  },
): StackCallOutcomes {
  const fr = opts.frictions;
  const at = (sec: number | null, useModel: boolean): StackOutcome | null => {
    if (sec === null) return null;
    const f = { ...fr, entryDelaySec: sec };
    const r = useModel
      ? opts.learned
        ? replayLearned(opts.learned, trade, f)
        : replayExitPlan(trade, opts.exitPlan, f)
      : replayExitPlan(trade, opts.ladder, f);
    if (!r) return null;
    return {
      returnPct: Number(r.returnPct.toFixed(2)),
      hit: goalHitFrom(trade, sec, fr.fillPenaltyPct),
      reason: r.reason,
    };
  };
  return {
    baseline: at(fr.entryDelaySec, false),
    exit: at(fr.entryDelaySec, true),
    entry: at(buySec, false),
    stack: at(buySec, true),
  };
}

/** One seat's calls on the stack exam's layers (StackSeatExam). */
export interface StackSeatRow {
  /** CuratedAlert.model: the contestant whose ledger the calls are on. */
  seat: string;
  /** The newest name the seat called under. */
  name: string | null;
  /** Calls every layer could trade (the seat's pool). */
  calls: number;
  layers: StackLayer[];
}

/**
 * Every seat's calls on the stack's layers (user ask 2026-12-09: "if we were to use the
 * best-performing entry and exit models, what would the avg profit of the current models be?").
 * Unlike the exam above, which takes each coin once at its first alert, this takes every call a
 * seat made, at its own alert, so a seat's figure is what following that seat would have made:
 * bought at the alert and sold on the ladder (baseline), timed by the entry timer, sold on the exit
 * model, or both. Fed one call at a time (`add`), so a window of calls never sits in memory.
 */
export class StackSeatExam {
  private readonly seats = new Map<
    string,
    {
      name: string | null;
      calls: number;
      results: Record<StackLayerName, { returnPct: number; hit: boolean | null }[]>;
    }
  >();

  constructor(
    private readonly opts: {
      entry: EntryTimerParams | null;
      ladder: FdsaExitPlan;
      exitPlan: FdsaExitPlan;
      learned: LearnedTrader | null;
      frictions: LabFrictions;
    },
  ) {}

  /** One call: skipped (false) when a layer can't trade it, as examStack's pool. */
  add(seat: string, name: string | null, trade: LabTrade): boolean {
    const { opts } = this;
    const series = entrySeriesOfTrade(trade);
    if (!series || !replayExitPlan(trade, opts.ladder, opts.frictions)) return false;
    const buySec = opts.entry ? stackEntrySec(opts.entry, series) : null;
    const o = stackCallOutcomes(trade, buySec, opts);
    let s = this.seats.get(seat);
    if (!s) {
      s = { name, calls: 0, results: { baseline: [], entry: [], exit: [], stack: [] } };
      this.seats.set(seat, s);
    }
    if (name) s.name = name;
    s.calls += 1;
    const push = (layer: StackLayerName, r: StackOutcome | null) => {
      if (r) s.results[layer].push({ returnPct: r.returnPct, hit: r.hit });
    };
    push("baseline", o.baseline);
    push("exit", o.exit);
    if (opts.entry) {
      push("entry", o.entry);
      push("stack", o.stack);
    }
    return true;
  }

  /** The seats, most calls first. */
  rows(): StackSeatRow[] {
    const names: StackLayerName[] = this.opts.entry
      ? ["baseline", "entry", "exit", "stack"]
      : ["baseline", "exit"];
    return [...this.seats.entries()]
      .map(([seat, s]) => ({
        seat,
        name: s.name,
        calls: s.calls,
        layers: names.map((n) => summarizeStackLayer(n, s.calls, s.results[n])),
      }))
      .sort((a, b) => b.calls - a.calls);
  }
}
