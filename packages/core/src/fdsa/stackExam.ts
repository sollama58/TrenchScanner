/**
 * The exit model's exam beside the bot's ladder (user decisions 2026-12-08, "Net return, hit rate
 * beside"): on the same called coins, every call is bought at the alert and sold two ways, each
 * reported the same way, net return a trade after the fill and sale penalties with the goal hit rate
 * beside it.
 *
 * The layers:
 *   - baseline: sold on the bot's ladder (EXIT_PLAN);
 *   - exit:     sold on the exit model (the tuned rule, and the learned trader on it when there is one).
 *
 * The entry timer's layers ("entry", "stack") left with the entry model (owner decision 2026-12-09,
 * "Remove it entirely"): every call is bought at its own alert. Runs saved before then still carry
 * them, so readers take the layers by name.
 *
 * The hit rate is the project's goal metric from what the trade paid: the price reaches
 * WIN_MULTIPLE x the fill (1% over the price) within WIN_WINDOW_MINUTES of the alert, before it
 * falls to DISQUALIFYING_DRAWDOWN_FRACTION of the fill (exitSeller.ts goalHitFrom). The trades replay
 * over the recorded price paths through the exit lab (exitLab.ts), so the desk's own per-tick
 * decision runs every exit. Pure.
 */
import { wilsonBounds } from "../wilson.js";
import type { FdsaExitPlan } from "./exitPlan.js";
import { replayExitPlan, type LabFrictions, type LabTrade } from "./exitLab.js";
import type { LearnedTrader } from "./learnedTrader.js";
import { goalHitFrom, sellOn } from "./exitSeller.js";

const Z95 = 1.96;

/** The layers an exam runs now; "entry" and "stack" only on runs saved before 2026-12-09. */
export type StackLayerName = "baseline" | "exit";

export interface StackLayer {
  name: StackLayerName;
  /** Coins the layer could replay. */
  trades: number;
  /** Coins in the exam the layer couldn't trade. */
  skipped: number;
  /** Goal hit rate from the fill, with its 95% Wilson range. */
  hitRate: number | null;
  hitLower: number | null;
  hitUpper: number | null;
  meanReturnPct: number | null;
  /** 95% interval half-width of the mean return. */
  returnHalfWidthPct: number | null;
  /** Summed return over every coin in the exam: what the layer made in all. */
  totalReturnPct: number;
}

export interface StackExam {
  /** Coins examined: those the ladder can replay from the alert. */
  coins: number;
  /** Whether the learned trader took part (else the exit model's rule sells alone). */
  learnedTrader: boolean;
  layers: StackLayer[];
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

export interface StackExamOptions {
  ladder: FdsaExitPlan;
  exitPlan: FdsaExitPlan;
  learned: LearnedTrader | null;
  frictions: LabFrictions;
}

/** One trade's result under a layer: net return and the goal hit from its fill. */
export interface StackOutcome {
  returnPct: number;
  hit: boolean | null;
  /** How the position closed (exitLab.ts LabExitReason). */
  reason: string;
}

/** One call bought at the alert and sold on the ladder and on the exit model; null when it can't replay. */
export function stackCallOutcomes(
  trade: LabTrade,
  opts: StackExamOptions,
): { baseline: StackOutcome | null; exit: StackOutcome | null } {
  const fr = opts.frictions;
  const sec = fr.entryDelaySec;
  const outcome = (r: { returnPct: number; reason: string } | null): StackOutcome | null =>
    r
      ? {
          returnPct: Number(r.returnPct.toFixed(2)),
          hit: goalHitFrom(trade, sec, fr.fillPenaltyPct),
          reason: r.reason,
        }
      : null;
  return {
    baseline: outcome(replayExitPlan(trade, opts.ladder, fr)),
    exit: outcome(sellOn({ plan: opts.exitPlan, learned: opts.learned }, trade, fr)),
  };
}

/** Runs both layers over `trades` (the exam's later coins: the exit model wasn't fitted on them). */
export function examStack(trades: readonly LabTrade[], opts: StackExamOptions): StackExam {
  const baseline: { returnPct: number; hit: boolean | null }[] = [];
  const exit: { returnPct: number; hit: boolean | null }[] = [];
  let coins = 0;
  for (const trade of trades) {
    const o = stackCallOutcomes(trade, opts);
    // Only coins the ladder can trade from the alert, so the layers share one population.
    if (!o.baseline) continue;
    coins += 1;
    baseline.push(o.baseline);
    if (o.exit) exit.push(o.exit);
  }
  return {
    coins,
    learnedTrader: opts.learned !== null,
    layers: [summarizeStackLayer("baseline", coins, baseline), summarizeStackLayer("exit", coins, exit)],
  };
}

/** One seat's calls on the exam's layers (StackSeatExam). */
export interface StackSeatRow {
  /** CuratedAlert.model: the contestant whose ledger the calls are on. */
  seat: string;
  /** The newest name the seat called under. */
  name: string | null;
  /** Calls the ladder could trade (the seat's pool). */
  calls: number;
  layers: StackLayer[];
}

/**
 * Every seat's calls on the ladder and the exit model (user ask 2026-12-09: "what would the avg
 * profit of the current models be?"). Unlike the exam above, which takes each coin once at its first
 * alert, this takes every call a seat made, at its own alert, so a seat's figure is what following
 * that seat would have made. Fed one call at a time (`add`), so a window of calls never sits in
 * memory.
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

  constructor(private readonly opts: StackExamOptions) {}

  /** One call: skipped (false) when the ladder can't trade it, as examStack's pool. */
  add(seat: string, name: string | null, trade: LabTrade): boolean {
    const o = stackCallOutcomes(trade, this.opts);
    if (!o.baseline) return false;
    let s = this.seats.get(seat);
    if (!s) {
      s = { name, calls: 0, results: { baseline: [], exit: [] } };
      this.seats.set(seat, s);
    }
    if (name) s.name = name;
    s.calls += 1;
    s.results.baseline.push(o.baseline);
    if (o.exit) s.results.exit.push(o.exit);
    return true;
  }

  /** The seats, most calls first. */
  rows(): StackSeatRow[] {
    return [...this.seats.entries()]
      .map(([seat, s]) => ({
        seat,
        name: s.name,
        calls: s.calls,
        layers: (["baseline", "exit"] as const).map((n) => summarizeStackLayer(n, s.calls, s.results[n])),
      }))
      .sort((a, b) => b.calls - a.calls);
  }
}
