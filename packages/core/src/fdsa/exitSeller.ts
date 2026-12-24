/**
 * How the exit model sells a position, and the project's goal metric from a fill: shared by the
 * exit lab's exam (stackExam.ts), the exit model's live pricing of every call (the worker's
 * alertExitPricing.ts) and its saved seller (exitModelSeller.ts). Pure.
 */
import { DISQUALIFYING_DRAWDOWN_FRACTION, WIN_MULTIPLE, WIN_WINDOW_MINUTES } from "../curation/labels.js";
import type { FdsaExitPlan } from "./exitPlan.js";
import {
  packedLabPoints,
  replayExitPlan,
  type LabFrictions,
  type LabResult,
  type LabTrade,
} from "./exitLab.js";
import { replayLearned, type LearnedTrader } from "./learnedTrader.js";

/**
 * The goal metric from a buy `entrySec` after the alert: true when the price reaches WIN_MULTIPLE x
 * the fill within WIN_WINDOW_MINUTES of the alert before the stop, false otherwise; null when the
 * path ends before either and before the window does.
 */
export function goalHitFrom(trade: LabTrade, entrySec: number, fillPenaltyPct: number): boolean | null {
  const pts = packedLabPoints(trade.points);
  let i = -1;
  for (let j = 0; j < pts.length && pts.sec(j) <= entrySec; j++) i = j;
  if (i < 0) return null;
  const fill = pts.rel(i) * (1 + fillPenaltyPct / 100);
  if (!(fill > 0)) return null;
  const windowSec = WIN_WINDOW_MINUTES * 60;
  for (let j = i + 1; j < pts.length && pts.sec(j) <= windowSec; j++) {
    const rel = pts.rel(j);
    if (rel >= WIN_MULTIPLE * fill) return true;
    if (rel <= DISQUALIFYING_DRAWDOWN_FRACTION * fill) return false;
  }
  const last = pts.lastSec();
  return last >= windowSec ? false : null;
}

/** How a position is sold: the exit model's rule, and the learned trader on it when there is one. */
export interface ExitSeller {
  plan: FdsaExitPlan;
  learned: LearnedTrader | null;
}

export function sellOn(seller: ExitSeller, trade: LabTrade, fr: LabFrictions): LabResult | null {
  return seller.learned ? replayLearned(seller.learned, trade, fr) : replayExitPlan(trade, seller.plan, fr);
}
