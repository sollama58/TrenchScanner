import {
  scoreBoosted,
  trainBoostedCurator,
  type BoostedCuratorParams,
  type BoostingRow,
} from "../curation/boosting.js";
import {
  packedLabPoints,
  replayExitPlan,
  summarizeLab,
  type LabFrictions,
  type PackedLabPoints,
  type LabResult,
  type LabSummary,
  type LabTick,
  type LabTrade,
} from "./exitLab.js";
import type { FdsaExitPlan } from "./exitPlan.js";

/**
 * The learned trader, phase 2 of the trader models (owner decisions 2026-11-07 "Lab, tuned rule,
 * then learned" and 2026-11-12 "Tuned plan as floor, then phase 2"): a model that watches an open
 * position tick by tick and decides how much of it to sell, trained on the same recorded price
 * paths the exit lab replays.
 *
 * It runs on top of a rule plan, its safety net, never instead of it: on every tick the net's own
 * stop, trail, partials and stall decide first, exactly as on the desk, and the model is asked
 * only when the net holds. The net is either the lab's tuned plan or a wider one built from it
 * (learnedNetPlan: break-even locked from 2x and a looser trail, the tuned stop and caps kept), so
 * the model, not a tight trail, decides whether to ride a pullback in profit. Nothing loosens the
 * -50% stop (adaptiveExit.ts).
 *
 * How it sells (user ask 2026-12-10, "learning how to actually trade tokens, holding through
 * drawdown/pullbacks while in profit, and knowing how much to sell and when"; until then it could
 * only sell everything at once, which on 2026-12-10's run made most exits and kept 30% of the
 * peak against the ladder's 54%): its odds that selling now beats holding set how much of the
 * original position should be sold by now (soldTarget): nothing under `cut`, a quarter at `cut`,
 * then by quarters up to everything at `fullCut`. A sale is never bought back, so a position
 * scales out as the odds climb and holds what is left while they fall back. `fullCut` equal to
 * `cut` is the old sell-everything trader, and every model saved before 2026-12-10 reads that way.
 *
 * What it learns. Per tick the net holds, one replay of the net alone gives what selling
 * everything right then would have returned, and what holding on under the net did return. The
 * label is whether selling then beat holding. The model (the curator's gradient-boosted trees,
 * logistic) reads only what the desk could see at that tick: the position (multiple, peak, floor,
 * time held), the last two minutes of the coin's tape (returns, range, trade count, net SOL in),
 * and the coin at the buy (its market cap and its run into the buy). Not what it has sold: the
 * labels come from the net alone, so that input would only ever show the net's own partials, and
 * leaving it out makes the odds on a tick the same however much was sold before it. Nothing an
 * alert model said: the seat's confidence and calibrated odds were inputs for part of 2026-12-09
 * and were taken out so the exit model judges every position the same way whichever model called
 * it (user ask 2026-12-09). Its only clock is the position's own (time held).
 *
 * The net, the cut and the full cut are picked on the training coins by full replays, with "the
 * tuned plan alone" among the choices, so on the coins it trained on it can't do worse than the
 * plan.
 *
 * Shadow only: the lab reports it beside the plans on the later coins it never saw, and Profit on
 * the alert pages is priced on the tuned rule alone (user pick 2026-12-10, "Keep tuned plan as the
 * pricer"). Nothing here changes what the desk runs.
 */

export const LEARNED_TRADER_FEATURES = [
  "multiple",
  "peak",
  "fromPeak",
  "overFloor",
  "heldSec",
  // "soldFraction" was an input until 2026-12-10 (see the header); learnedTraderFeatures still
  // gives it so models saved before score as they were fitted.
  "ret10",
  "ret30",
  "ret60",
  "ret120",
  "high60",
  "low60",
  "changes30",
  "changes120",
  "netSol30",
  "netSol120",
  // The coin at the buy (user ask 2026-12-09: "give the exit model the call's context"): its size
  // and its last two minutes before the buy. Nothing the calling seat said (taken out the same
  // day, user ask: "make sure the Exit models truly operate independently of the Alert Models").
  // The names keep "call" so runs saved before still score the same inputs.
  "callMcapLog",
  "preRet60",
  "preRet120",
  "preChanges120",
  "preNetSol120",
] as const;

/** The odds cuts tried: where it starts selling. */
const CUTS = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9];
/** How far over the cut everything is sold: 0 sells everything at the cut. */
const FULL_SPANS = [0, 0.1, 0.2, 0.3];
/** A choice must beat the plan alone on the training coins by this many points of mean return. */
const MIN_GAIN_PCT = 0.25;

/** Index of the last point at or before `sec` (-1 if none). */
function indexAt(points: PackedLabPoints, sec: number): number {
  let lo = 0;
  let hi = points.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points.sec(mid) <= sec) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/**
 * The coin-at-the-buy inputs, the same on every tick of a trade: log10 of the market cap at the
 * buy (the alert), and the coin's run into it from
 * the recorded seconds before it (LabTrade.pre, on the alert's scale: 1 at the alert). Null where
 * the trade doesn't carry it.
 */
export function learnedContextFeatures(trade: LabTrade): Record<string, number | null> {
  const ctx = trade.context;
  const pre = packedLabPoints(trade.pre ?? []);
  const relBefore = (back: number) => {
    let rel: number | null = null;
    for (let i = 0; i < pre.length; i++) {
      if (pre.sec(i) > -back) break;
      rel = pre.rel(i);
    }
    return rel;
  };
  const preRet = (back: number) => {
    const then = relBefore(back);
    return then !== null && then > 0 ? 1 / then - 1 : null;
  };
  let preChanges120: number | null = null;
  let preNetSol120: number | null = null;
  for (let i = 0; i < pre.length; i++) {
    if (pre.sec(i) < -120) continue;
    preChanges120 = (preChanges120 ?? 0) + (pre.changes(i) ?? 1);
    const net = pre.netSol(i);
    if (net !== undefined) preNetSol120 = (preNetSol120 ?? 0) + net;
  }
  return {
    callMcapLog: ctx?.mcapUsd && ctx.mcapUsd > 0 ? Math.log10(ctx.mcapUsd) : null,
    preRet60: preRet(60),
    preRet120: preRet(120),
    preChanges120,
    preNetSol120,
  };
}

/** The model's inputs at a tick: the position and the tape up to that second, nothing later. */
export function learnedTraderFeatures(
  trade: LabTrade,
  tick: LabTick,
  context: Record<string, number | null> = learnedContextFeatures(trade),
): Record<string, number | null> {
  const pts = packedLabPoints(trade.points);
  const i = indexAt(pts, tick.sec);
  const now = i >= 0 ? pts.rel(i) : null;
  const relAt = (sec: number) => {
    const j = indexAt(pts, sec);
    return j >= 0 ? pts.rel(j) : null;
  };
  const ret = (back: number) => {
    const then = relAt(tick.sec - back);
    return now !== null && then !== null && then > 0 ? now / then - 1 : null;
  };
  let high = now ?? 0;
  let low = now ?? Infinity;
  let changes30 = 0;
  let changes120 = 0;
  let netSol30: number | null = null;
  let netSol120: number | null = null;
  for (let j = i; j >= 0 && pts.sec(j) > tick.sec - 120; j--) {
    const sec = pts.sec(j);
    const rel = pts.rel(j);
    const in30 = sec > tick.sec - 30;
    const n = pts.changes(j) ?? 1;
    changes120 += n;
    if (in30) changes30 += n;
    const net = pts.netSol(j);
    if (net !== undefined) {
      netSol120 = (netSol120 ?? 0) + net;
      if (in30) netSol30 = (netSol30 ?? 0) + net;
    }
    if (sec > tick.sec - 60) {
      high = Math.max(high, rel);
      low = Math.min(low, rel);
    }
  }
  return {
    multiple: tick.multiple,
    peak: tick.peakMultiple,
    fromPeak: tick.peakMultiple > 0 ? tick.multiple / tick.peakMultiple : null,
    overFloor: tick.floorMultiple > 0 ? tick.multiple / tick.floorMultiple : null,
    heldSec: tick.heldSec,
    soldFraction: tick.soldFraction,
    ret10: ret(10),
    ret30: ret(30),
    ret60: ret(60),
    ret120: ret(120),
    high60: now && now > 0 ? high / now : null,
    low60: now && now > 0 && Number.isFinite(low) ? low / now : null,
    changes30,
    changes120,
    netSol30,
    netSol120,
    ...context,
  };
}

/** One tick the plan held: its inputs and what selling everything there would have returned. */
export interface TracedTick {
  features: Record<string, number | null>;
  /** Return, percent, had everything been sold on this tick, and the hold that sale would end. */
  exitPct: number;
  holdSec: number;
}

/** A trade under the plan alone: every tick it held, and how the plan itself ended. */
export interface TracedTrade {
  trade: LabTrade;
  ticks: TracedTick[];
  plan: LabResult;
}

/** Replays `plan` alone on each trade, keeping every tick it held. Untradeable paths drop out. */
export function traceTrades(
  trades: readonly LabTrade[],
  plan: FdsaExitPlan,
  fr: LabFrictions,
): TracedTrade[] {
  const out: TracedTrade[] = [];
  for (const trade of trades) {
    const ticks: TracedTick[] = [];
    const last = packedLabPoints(trade.points).lastSec();
    const context = learnedContextFeatures(trade);
    const result = replayExitPlan(trade, plan, fr, (tick) => {
      ticks.push({
        features: learnedTraderFeatures(trade, tick, context),
        exitPct: (tick.exitValue - 1) * 100,
        holdSec: Math.min(tick.sec + fr.sellDelaySec, last) - fr.entryDelaySec,
      });
      return false;
    });
    if (result) out.push({ trade, ticks, plan: result });
  }
  return out;
}

const meanReturn = (rs: readonly LabResult[]) =>
  rs.length ? rs.reduce((s, r) => s + r.returnPct, 0) / rs.length : -Infinity;

export type LearnedTraderModel = Omit<BoostedCuratorParams, "threshold">;

/** Which net the trader rides on: the tuned plan itself, or the wider one built from it. */
export type LearnedNet = "tuned" | "wide";

/**
 * The wider net (see the header): the tuned plan's stop, hold cap and stall, break-even locked
 * once 2x, and a trail giving back 40% of the peak from 2x, with no partials of its own, so what
 * to sell on the way up and whether to ride a pullback are the model's to decide.
 */
export function learnedNetPlan(plan: FdsaExitPlan): FdsaExitPlan {
  return {
    stopMultiple: plan.stopMultiple,
    lockIns: [{ atMultiple: 2, floorMultiple: 1 }],
    trail: [{ fromMultiple: 2, fraction: 0.4 }],
    partials: [],
    maxHoldMinutes: plan.maxHoldMinutes,
    stall: plan.stall,
  };
}

/**
 * Share of the original position that should be sold by now at these odds: none under `cut`, a
 * quarter at it, then by quarters to everything at `fullCut` (everything at `cut` when
 * `fullCut` <= `cut`, the sell-everything trader).
 */
export function soldTarget(odds: number, cut: number, fullCut: number): number {
  if (!(odds >= cut)) return 0;
  if (!(fullCut > cut) || odds >= fullCut) return 1;
  // The epsilon keeps a step's own edge on it (0.7 on 0.6..0.9 is 0.9999... thirds in floats).
  return 0.25 + 0.25 * Math.floor(((odds - cut) / (fullCut - cut)) * 3 + 1e-9);
}

export interface LearnedTrader {
  model: LearnedTraderModel;
  /** The odds at or over which it starts selling; Infinity = never (the plan alone was best). */
  cut: number;
  /** The odds at or over which everything is sold; at or under `cut`, everything goes at `cut`. */
  fullCut: number;
  /** The net it rides on (the tuned plan, or learnedNetPlan of it). */
  plan: FdsaExitPlan;
  net: LearnedNet;
  rows: number;
  /** Share of training ticks where selling then beat holding on. */
  sellShare: number;
  train: LabSummary;
}

/**
 * Most trades the trader is fitted on, the newest kept. Every tick of every trade is a row of ~20
 * inputs held at once, and the lab replays every call since 2026-12-09: on its first run that way
 * (about 10,000 training calls, ~180 ticks each) the fit ran its 1 GB thread out of heap. 2,500 is
 * about what it was fitted on before (1,730 coins on 2026-12-09's last run of first alerts).
 */
export const LEARNED_MAX_TRAIN_TRADES = 2_500;

/**
 * Per-tick odds, kept by the tick's second. Every input the model reads is the same on a tick
 * however much was sold before it (see the header), so one trade's odds serve every replay of it
 * on the same net; only models fitted since 2026-12-10 leave "soldFraction" out, so a memo is only
 * used for those.
 */
type OddsMemo = Map<number, number>;

function oddsHook(
  trader: Pick<LearnedTrader, "model" | "cut" | "fullCut">,
  trade: LabTrade,
  memo?: OddsMemo,
): (tick: LabTick) => number {
  const context = learnedContextFeatures(trade);
  return (tick) => {
    let odds = memo?.get(tick.sec);
    if (odds === undefined) {
      odds = scoreBoosted(trader.model, learnedTraderFeatures(trade, tick, context));
      memo?.set(tick.sec, odds);
    }
    return soldTarget(odds, trader.cut, trader.fullCut);
  };
}

/** Trains the trader on `trades` over `plan`; null when there are too few ticks to learn from. */
export async function trainLearnedTrader(
  trades: readonly LabTrade[],
  plan: FdsaExitPlan,
  fr: LabFrictions,
  opts: { minRows?: number; seed?: number; maxTrades?: number; nets?: readonly LearnedNet[] } = {},
): Promise<LearnedTrader | null> {
  const max = opts.maxTrades ?? LEARNED_MAX_TRAIN_TRADES;
  const newest =
    trades.length > max
      ? [...trades].sort((a, b) => a.alertAt.getTime() - b.alertAt.getTime()).slice(-max)
      : trades;
  // The plan alone unless a choice beats it on the training coins by more than noise.
  const alone: LabResult[] = [];
  for (const t of newest) {
    const r = replayExitPlan(t, plan, fr);
    if (r) alone.push(r);
  }
  let best: { trader: LearnedTrader; mean: number } | null = null;
  const aloneMean = meanReturn(alone);
  for (const net of opts.nets ?? (["tuned", "wide"] as const)) {
    const base = net === "wide" ? learnedNetPlan(plan) : plan;
    const traced = traceTrades(newest, base, fr);
    const rows: BoostingRow[] = [];
    let sells = 0;
    for (const t of traced) {
      for (const k of t.ticks) {
        const sell = k.exitPct > t.plan.returnPct ? 1 : 0;
        sells += sell;
        // Grouped by coin: a coin's several calls (one trade each) share a tape, so they must fall
        // on the same side of the trees' own early-stopping split.
        rows.push({
          anchorAt: t.trade.alertAt,
          tokenId: t.trade.mint,
          features: k.features,
          labelValue: sell,
        });
      }
    }
    if (rows.length < (opts.minRows ?? 500) || sells === 0 || sells === rows.length) continue;
    const model = await trainBoostedCurator(rows, {
      objective: "logistic",
      featureNames: LEARNED_TRADER_FEATURES,
      bagSeeds: 1,
      maxTrees: 200,
      runWeightPerDoubling: 0,
      seed: opts.seed ?? 1,
    });
    const memos = traced.map((): OddsMemo => new Map());
    for (const cut of CUTS) {
      for (const span of FULL_SPANS) {
        const fullCut = cut + span;
        if (span > 0 && fullCut >= 1) continue;
        const results: LabResult[] = [];
        traced.forEach((t, i) => {
          const r = replayExitPlan(t.trade, base, fr, oddsHook({ model, cut, fullCut }, t.trade, memos[i]));
          if (r) results.push(r);
        });
        const m = meanReturn(results);
        if (m > aloneMean + MIN_GAIN_PCT && (!best || m > best.mean)) {
          best = {
            mean: m,
            trader: {
              model,
              cut,
              fullCut,
              plan: base,
              net,
              rows: rows.length,
              sellShare: sells / rows.length,
              train: summarizeLab(results),
            },
          };
        }
      }
    }
    if (!best) {
      // The plan alone so far: kept as a "never" trader, so the report still shows what it fitted.
      best = {
        mean: -Infinity,
        trader: {
          model,
          cut: Infinity,
          fullCut: Infinity,
          plan,
          net: "tuned",
          rows: rows.length,
          sellShare: sells / rows.length,
          train: summarizeLab(alone),
        },
      };
    }
  }
  return best?.trader ?? null;
}

/** The trader's results on `trades` (a full replay of each, one odds memo a trade). */
export function scoreLearnedTrader(
  trader: LearnedTrader,
  trades: readonly LabTrade[],
  fr: LabFrictions,
): LabResult[] {
  const out: LabResult[] = [];
  for (const t of trades) {
    const r = replayLearned(trader, t, fr);
    if (r) out.push(r);
  }
  return out;
}

/** The trader on one trade by a full replay, the model asked on each tick its net holds. */
export function replayLearned(
  trader: Pick<LearnedTrader, "model" | "cut" | "fullCut" | "plan">,
  trade: LabTrade,
  fr: LabFrictions,
): LabResult | null {
  if (!Number.isFinite(trader.cut)) return replayExitPlan(trade, trader.plan, fr);
  return replayExitPlan(trade, trader.plan, fr, oddsHook(trader, trade));
}
