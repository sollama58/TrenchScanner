/**
 * The Admin "Exit model" section's reading of its reports (user ask 2026-12-08, project thread
 * "Build a full stack of entry and exit models"; the entry timer was removed 2026-12-09, owner
 * decision "Remove it entirely"): the exit lab's latest run (GET /admin/fdsa/lab, the
 * fdsa-exit-lab heartbeat's meta, worker's jobs/fdsaExitLabJob.ts exitLabMeta) and its saved runs
 * (GET /admin/models/exit). Pure, so the meta's flat keys are read in one tested place.
 */

/** A hit rate with its 95% range, as the stack exam's layers carry it. */
export interface HitShape {
  hitRate: number | null;
  hitLower: number | null;
  hitUpper: number | null;
}

/** "33.7% (30.5-37.0%)", or a dash with no sample. */
export function hitText(s: HitShape): string {
  if (s.hitRate === null) return "–";
  const pct = (v: number) => (v * 100).toFixed(1);
  const range = s.hitLower !== null && s.hitUpper !== null ? ` (${pct(s.hitLower)}-${pct(s.hitUpper)}%)` : "";
  return `${pct(s.hitRate)}%${range}`;
}

/** A signed percentage: "+5.3%", "-9.1%", with "±4.5" when an interval is known. */
export function returnText(pctValue: number | null | undefined, halfWidth?: number | null): string {
  if (pctValue === null || pctValue === undefined || !Number.isFinite(pctValue)) return "–";
  const sign = pctValue > 0 ? "+" : "";
  const hw = halfWidth !== null && halfWidth !== undefined ? ` ±${halfWidth.toFixed(1)}` : "";
  return `${sign}${pctValue.toFixed(1)}%${hw}`;
}

/** One plan's summary as the lab's meta holds it (fdsaExitLabJob.ts flat()). */
export interface LabSummaryRow {
  trades: number | null;
  meanReturnPct: number | null;
  medianReturnPct: number | null;
  profitable: number | null;
  stopLossMeanPct: number | null;
  doubledMeanPct: number | null;
  notDoubledMeanPct: number | null;
  captureOfPeak: number | null;
  medianHoldSec: number | null;
  /** Exits by reason ("stop_loss", "floor", "partial", "stall", "max_hold", "path_end", "learned"). */
  exits: Record<string, number>;
}

export interface ExitLabResponse {
  ranAt: string | null;
  lastError?: string | null;
  report: Record<string, unknown> | null;
}

export interface LabPlanLine {
  key: string;
  label: string;
  note: string;
  test: LabSummaryRow | null;
  train: LabSummaryRow | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** A flat summary from the meta, or null when it is missing or not an object. */
export function readLabSummary(v: unknown): LabSummaryRow | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const exits: Record<string, number> = {};
  for (const [k, x] of Object.entries(o)) {
    if (k.startsWith("exit_") && typeof x === "number" && x > 0) exits[k.slice("exit_".length)] = x;
  }
  return {
    trades: num(o.trades),
    meanReturnPct: num(o.meanReturnPct),
    medianReturnPct: num(o.medianReturnPct),
    profitable: num(o.profitable),
    stopLossMeanPct: num(o.stopLossMeanPct),
    doubledMeanPct: num(o.doubledMeanPct),
    notDoubledMeanPct: num(o.notDoubledMeanPct),
    captureOfPeak: num(o.captureOfPeak),
    medianHoldSec: num(o.medianHoldSec),
    exits,
  };
}

/**
 * The plans the lab scores, in the order the Exit tab lists them: the live exits first (the bot's
 * ladder, FDSA's default), then what the lab picked and learned, then the reference rules.
 */
const LAB_PLANS: { key: string; label: string; note: string }[] = [
  {
    key: "ladder",
    label: "Bot ladder (live)",
    note: "EXIT_PLAN: 35% at 2x, 30% at 4x, 25% at 10x, 40% trail, -50% stop. What the trading bot runs and every return figure assumes.",
  },
  {
    key: "fdsaDefault",
    label: "FDSA default (live)",
    note: "The plan FDSA's desk starts from when Claude's own plan is missing.",
  },
  {
    key: "tuned",
    label: "Tuned rule",
    note: "The grid plan with the best mean return on the earlier days. Nothing runs it yet.",
  },
  {
    key: "learned",
    label: "Learned trader (shadow)",
    note: "A per-tick model that sells by quarters as its odds of the top climb, on the tuned rule or a wider net it picks. Shadow: nothing runs it yet.",
  },
  { key: "preLabDefault", label: "FDSA default before the lab", note: "FDSA's plan before 2026-11-07." },
  { key: "auditTrail", label: "Audit: 20% trail from 1.2x", note: "From the 2026-11-07 model audit." },
  { key: "auditTake", label: "Audit: take 1.3x", note: "From the 2026-11-07 model audit." },
];

/** The exit roster's styles, in the order the lab runs them (core's EXIT_STYLES). */
export const EXIT_STYLE_LABELS: Record<string, string> = {
  scalper: "Scalper",
  ladder: "Ladder",
  runner: "Runner",
  trailer: "Trailer",
};

/** Every plan the run reported, with its held-out (test) and training summaries. */
export function labPlanLines(report: Record<string, unknown> | null | undefined): LabPlanLine[] {
  if (!report) return [];
  const out: LabPlanLine[] = [];
  for (const p of LAB_PLANS) {
    const test = readLabSummary(report[`${p.key}Test`]);
    const train = readLabSummary(report[`${p.key}Train`]);
    if (!test && !train) continue;
    out.push({ ...p, test, train });
  }
  // The exit roster's styles (core's fdsa/exitRoster.ts, since 2026-12-10), each its own pick.
  for (const [style, label] of Object.entries(EXIT_STYLE_LABELS)) {
    const test = readLabSummary(report[`roster_${style}Test`]);
    if (!test) continue;
    out.push({
      key: `roster_${style}`,
      label: `Style: ${label} (shadow)`,
      note: describePlan(readPlan(report[`roster_${style}Plan`])) ?? "",
      test,
      train: null,
    });
  }
  for (let i = 1; i <= 10; i++) {
    const test = readLabSummary(report[`runnerUp${i}Test`]);
    if (!test) break;
    out.push({
      key: `runnerUp${i}`,
      label: `Runner-up ${i}`,
      note: describePlan(readPlan(report[`runnerUp${i}Plan`])) ?? "",
      test,
      train: null,
    });
  }
  return out;
}

/** The FDSA exit plan shape (core's fdsa/exitPlan.ts), as the lab stores it (JSON text). */
export interface ExitPlanShape {
  stopMultiple: number;
  lockIns: { atMultiple: number; floorMultiple: number }[];
  trail: { fromMultiple: number; fraction: number }[];
  partials: { atMultiple: number; sellFraction: number }[];
  maxHoldMinutes: number;
  stall: { afterMinutes: number; belowMultiple: number } | null;
}

/** A plan from the meta's JSON text, or null when it isn't one. */
export function readPlan(v: unknown): ExitPlanShape | null {
  if (typeof v !== "string") return null;
  try {
    const p = JSON.parse(v) as Partial<ExitPlanShape>;
    if (typeof p.stopMultiple !== "number" || typeof p.maxHoldMinutes !== "number") return null;
    return {
      stopMultiple: p.stopMultiple,
      lockIns: Array.isArray(p.lockIns) ? p.lockIns : [],
      trail: Array.isArray(p.trail) ? p.trail : [],
      partials: Array.isArray(p.partials) ? p.partials : [],
      maxHoldMinutes: p.maxHoldMinutes,
      stall: p.stall ?? null,
    };
  } catch {
    return null;
  }
}

const x = (v: number) => `${Number(v.toFixed(2))}x`;
const share = (v: number) => `${Math.round(v * 100)}%`;

/** A plan in one line: "stop 0.7x · trail 25% from 1.5x · sell 50% at 2x · stall 5 min under 1.2x · out at 30 min". */
export function describePlan(p: ExitPlanShape | null): string | null {
  if (!p) return null;
  const parts = [`stop ${x(p.stopMultiple)}`];
  for (const l of p.lockIns) parts.push(`floor ${x(l.floorMultiple)} once ${x(l.atMultiple)}`);
  for (const t of p.trail) parts.push(`trail ${share(t.fraction)} from ${x(t.fromMultiple)}`);
  for (const s of p.partials) parts.push(`sell ${share(s.sellFraction)} at ${x(s.atMultiple)}`);
  if (p.stall) parts.push(`stall ${p.stall.afterMinutes} min under ${x(p.stall.belowMultiple)}`);
  parts.push(`out at ${p.maxHoldMinutes} min`);
  return parts.join(" · ");
}

/** The learned trader's own figures from the meta, or null when the run had none. */
export function learnedTraderInfo(report: Record<string, unknown> | null | undefined): {
  cut: number | null;
  /** Where it has sold everything (since 2026-12-10; older runs sold all at the cut). */
  fullCut: number | null;
  net: string | null;
  trees: number | null;
  rows: number | null;
  sellShare: number | null;
} | null {
  const l = report?.learned;
  if (!l || typeof l !== "object" || Array.isArray(l)) return null;
  const o = l as Record<string, unknown>;
  return {
    cut: num(o.cut),
    fullCut: o.fullCut === undefined ? num(o.cut) : num(o.fullCut),
    net: typeof o.net === "string" ? o.net : null,
    trees: num(o.trees),
    rows: num(o.rows),
    sellShare: num(o.sellShare),
  };
}

/** The run's split and size: train and test trades, the first test day and the plans tried. */
export function labRunInfo(report: Record<string, unknown> | null | undefined): {
  alerts: number | null;
  trainTrades: number | null;
  testTrades: number | null;
  testFrom: string | null;
  plansTried: number | null;
  outageAlerts: number | null;
  skipped: string | null;
} | null {
  if (!report) return null;
  return {
    alerts: num(report.alerts),
    trainTrades: num(report.trainTrades),
    testTrades: num(report.testTrades),
    testFrom: typeof report.testFrom === "string" ? report.testFrom : null,
    plansTried: num(report.plansTried),
    outageAlerts: num(report.outageAlerts),
    skipped: typeof report.skipped === "string" ? report.skipped : null,
  };
}

/** Exit reasons in plain words. */
export const EXIT_REASON_LABEL: Record<string, string> = {
  stop_loss: "stop",
  floor: "floor",
  partial: "partials",
  stall: "stall",
  max_hold: "time cap",
  path_end: "path ended",
  learned: "model sold",
  manual: "manual",
};

/** "stop 41% · floor 30% · ..." from exit counts, largest first. */
export function exitMixText(exits: Record<string, number>): string {
  const total = Object.values(exits).reduce((s, v) => s + v, 0);
  if (total === 0) return "–";
  return Object.entries(exits)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${EXIT_REASON_LABEL[k] ?? k} ${Math.round((v / total) * 100)}%`)
    .join(" · ");
}

/**
 * Sub-tabs of the section, read from `#admin/entryexit/<tab>` (the hash keeps its old name so
 * saved links still open). Against the ladder, the whole picture, opens first; an old link to the
 * removed Entry tab lands there too.
 */
export const ENTRY_EXIT_TABS = [
  { id: "stack", label: "Against the ladder" },
  { id: "exit", label: "Exit lab" },
] as const;
export type EntryExitTab = (typeof ENTRY_EXIT_TABS)[number]["id"];

export function entryExitTabFromHash(hash: string): EntryExitTab {
  const m = /^#?admin\/entryexit\/([a-z]+)/.exec(hash);
  const id = m?.[1];
  return ENTRY_EXIT_TABS.some((t) => t.id === id) ? (id as EntryExitTab) : "stack";
}

/** One saved exit model run (GET /admin/models/exit, api's routes/adminExitModel.ts). */
export interface ExitModelRun {
  id: string;
  trainedAt: string;
  trainTrades: number;
  testTrades: number;
  testFrom: string | null;
  plansTried: number | null;
  plan: unknown;
  learner: { cut: number | null; trees: number | null; rows: number | null; sellShare: number | null } | null;
  test: { tuned: unknown; learned: unknown; ladder: unknown; fdsaDefault: unknown };
  /** The stack exam (core's fdsa/stackExam.ts); absent or null on runs before it. */
  stack?: StackExamView | null;
  /** The rolling exam (core's fdsa/exitRolling.ts); absent or null on runs before it. */
  rolling?: ExitRollingView | null;
  /** Each seat's calls on the stack's layers (core's StackSeatExam); absent or null on runs before it. */
  seats?: StackSeatView[] | null;
}

export interface StackSeatView {
  seat: string;
  name: string | null;
  calls: number;
  layers: StackLayerView[];
}

/** The newest run's seat table, and the run it came from; null before any run has one. */
export function latestSeats(
  runs: readonly ExitModelRun[],
): { run: ExitModelRun; seats: StackSeatView[] } | null {
  for (const run of runs) if (Array.isArray(run.seats)) return { run, seats: run.seats };
  return null;
}

/** The exit lab's rolling exam: a rule picked before each day, graded on the day. */
export interface ExitRollingView {
  days: {
    day: string;
    trainTrades: number;
    plan: unknown;
    trades: number;
    meanReturnPct: number | null;
    ladderMeanPct: number | null;
  }[];
  pooled: { trades: number; meanReturnPct: number | null; ladderMeanPct: number | null; planChanges: number };
  /** The pick rule the lab served (core fdsa/exitPick.ts); absent on runs before 2026-12-09. */
  chosenRule?: string;
  rules?: {
    rule: string;
    pooled: {
      trades: number;
      meanReturnPct: number | null;
      ladderMeanPct: number | null;
      planChanges: number;
    };
    selection: { trades: number; meanReturnPct: number | null } | null;
  }[];
}

/** What each pick rule means, for the Admin table. */
export const PICK_RULE_LABELS: Record<string, string> = {
  all: "Best mean over every earlier call",
  recent7: "Best mean over the last 7 days",
  recent3: "Best mean over the last 3 days",
  steady: "Best worse half (earlier vs later days)",
  default: "FDSA's fixed default plan",
};

/**
 * One layer of the stack exam. Runs since the entry model's removal (2026-12-09) carry "baseline"
 * and "exit" only; older saved runs also carry "entry" and "stack", which are still read.
 */
export interface StackLayerView {
  name: "baseline" | "entry" | "exit" | "stack";
  trades: number;
  skipped: number;
  hitRate: number | null;
  hitLower: number | null;
  hitUpper: number | null;
  meanReturnPct: number | null;
  returnHalfWidthPct: number | null;
  totalReturnPct: number;
}

export interface StackExamView {
  coins: number;
  /** Whether an entry timer was fitted: only on runs before its removal. */
  entryModel?: boolean;
  learnedTrader: boolean;
  layers: StackLayerView[];
}

/** What each layer buys and how it sells; "entry" and "stack" only appear on runs before 2026-12-09. */
export const STACK_LAYER_LABEL: Record<StackLayerView["name"], { label: string; note: string }> = {
  baseline: { label: "Baseline", note: "Every call bought at the alert, sold on the bot's ladder" },
  entry: { label: "Entry model (removed)", note: "The old entry timer's buys, sold on the bot's ladder" },
  exit: { label: "Exit model", note: "Every call bought at the alert, sold on the exit model" },
  stack: { label: "Entry + exit (removed)", note: "The old entry timer's buys, sold on the exit model" },
};

/** The newest run that carries a stack exam, or null. */
export function latestStack(
  runs: readonly ExitModelRun[],
): { run: ExitModelRun; stack: StackExamView } | null {
  for (const run of runs) if (run.stack && Array.isArray(run.stack.layers)) return { run, stack: run.stack };
  return null;
}

/** A layer's mean return by name, or null when the run has no such layer. */
export function stackLayerReturn(stack: StackExamView | null | undefined, name: StackLayerView["name"]) {
  return stack?.layers.find((l) => l.name === name)?.meanReturnPct ?? null;
}

/**
 * A run's held-out mean returns, and how far the tuned rule and the learned trader on it each
 * beat the bot's ladder on the same coins (percentage points; null without both figures).
 */
export function exitRunFigures(run: ExitModelRun): {
  tuned: number | null;
  learned: number | null;
  ladder: number | null;
  fdsaDefault: number | null;
  tunedOverLadder: number | null;
  learnedOverLadder: number | null;
} {
  const mean = (v: unknown) => readLabSummary(v)?.meanReturnPct ?? null;
  const tuned = mean(run.test.tuned);
  const learned = mean(run.test.learned);
  const ladder = mean(run.test.ladder);
  const over = (a: number | null) => (a !== null && ladder !== null ? a - ladder : null);
  return {
    tuned,
    learned,
    ladder,
    fdsaDefault: mean(run.test.fdsaDefault),
    tunedOverLadder: over(tuned),
    learnedOverLadder: over(learned),
  };
}

/** A saved plan (an object, unlike the heartbeat's JSON text) in one line. */
export function describeSavedPlan(plan: unknown): string | null {
  return describePlan(readPlan(plan && typeof plan === "object" ? JSON.stringify(plan) : plan));
}
