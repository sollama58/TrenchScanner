import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type * as z from "zod/v4";
import {
  prisma,
  Prisma,
  createLogger,
  buildAiReviewBrief,
  launcherTextInstructs,
  LAUNCHER_TEXT_GUARD_MODEL,
  decisionAnchor,
  curatorProbabilityOf,
  readFdsaBudget,
  readFdsaDeskConfig,
  readFdsaModelScreen,
  readFdsaScreenAnswer,
  readFdsaDecideAnswer,
  readFdsaReviseAnswer,
  buildFdsaDecideBrief,
  buildFdsaReviseBrief,
  fdsaModelLines,
  fdsaDecideSystemPrompt,
  fdsaReviewDedupeKey,
  FdsaScreenAnswerSchema,
  FdsaDecideAnswerSchema,
  FdsaReviseAnswerSchema,
  FDSA_SCREEN_SYSTEM_PROMPT,
  FDSA_REVISE_SYSTEM_PROMPT,
  FDSA_DESK_ID,
  FDSA_PROMPT_VERSIONS,
  FDSA_MODEL_SCREEN_MODEL,
  FDSA_MODEL_SCREEN_VERSION,
  FDSA_SCREEN_ENTRY_VERSION,
  FDSA_DEFAULT_EXIT_PLAN,
  type CurationDecision,
  type Env,
  type FdsaAnswerMeta,
  type FdsaDecideVerdict,
  type FdsaModelContext,
  type FdsaRead,
  type FdsaSeatRecord,
  type FdsaReviseBriefInput,
  type FdsaReviseVerdict,
  type FdsaScreenVerdict,
  type FdsaSpendSource,
  type FdsaStage,
  type FreshQuote,
  type JupiterClient,
  type ScoredToken,
} from "@trenchscanner/core";
import { anthropicClient, anthropicConfigured, describeAnthropicError } from "../ai/client.js";
import {
  estimateCallUsd,
  failedCallCostUsd,
  fdsaReviewsHeld,
  reserveFdsaSpend,
  responseCostUsd,
  settleAiSpend,
} from "../ai/budget.js";
import { comparablesFor } from "../ai/reviewer.js";

const logger = createLogger("fdsa-review");

/**
 * FDSA's review pipeline (owner decision 2026-10-31): every curated alert, one per token, is
 * screened - on the scanner model's own calibrated odds (FDSA_SCREEN_SOURCE "model", owner
 * decision 2026-11-02) or on a cheap model - and the shortlist goes to a full decide call that
 * says trade or pass and sets the entry exit plan. It runs alongside the AI reviewer (ai/reviewer.ts) and
 * changes nothing about it: its own prompts (core's fdsa/prompts.ts), its own table (FdsaReview),
 * its own spend cap (reserveFdsaSpend, ledger "fdsa"). It shares the reviewer's brief builder,
 * comparables, Anthropic client and launcher-text guard rather than forking them.
 *
 * Detached, like shadow reviews: emission enqueues an alert and moves on, so FDSA never delays or
 * changes the public feed. A trade verdict is a stored FdsaReview row (stage "decide", decision
 * "trade", exitPlan set); the paper desk picks those up in its pass and checks the signal's age,
 * the mint, the caps and the bankroll before it buys. Nothing here trades, holds a key or signs.
 *
 * Exit revisions on open positions (reviseFdsaPlan) go through the same client and the same cap,
 * out of the share kept for them, and ahead of any queued review.
 */

/** What emission hands FDSA about one curated alert. */
export interface FdsaAlert {
  tokenId: string;
  mint: string;
  scored: ScoredToken;
  decision: CurationDecision;
  candidateOutcomeId: string | null;
  curatedAlertId: string | null;
  /** When the alert went out: the signal's age, and the comparables' cutoff, count from here. */
  alertAt: Date;
  /**
   * How many of the scanner's calling seats called this coin in the emitting cycle, of how many
   * there are (AI evaluation 2026-11-01: coins called by most seats have been the better pool).
   * Null when emission couldn't say.
   */
  agreement?: { called: number; of: number; seats?: { id: string; name: string }[] } | null;
  /** The seat that made this alert: its id, name, what it is and the call's tier. Null when unknown. */
  seat?: { id: string; name: string; description: string | null; tier: string | null } | null;
}

// ── Market source ─────────────────────────────────────────────────────────

/**
 * A seconds-old quote for one mint - Jupiter's Tokens API read, with the last five minutes'
 * stats and the live holder count (core's FreshQuote). The decide stage takes one so the model
 * knows where the price stands now against the alert's anchor, and the desk's reviser takes one
 * for the revise brief's market block (AI evaluation 2026-11-01: that block was never filled
 * in). Null when the read failed or took too long: the briefs then say "unknown", never a stale
 * figure dressed as current.
 */
export interface FdsaMarketSource {
  freshQuote(mint: string): Promise<FreshQuote | null>;
}

/** How long a brief waits for its quote: the decide call is on the clock (maxSignalAgeSeconds). */
const FRESH_QUOTE_DEADLINE_MS = 3_000;

/** The scanner's own Jupiter client as a market source: one shared rate-limit gate, no second client. */
export function fdsaMarketFromJupiter(jupiter: Pick<JupiterClient, "getFreshQuotes">): FdsaMarketSource {
  return {
    async freshQuote(mint) {
      try {
        const quotes = await jupiter.getFreshQuotes([mint], { deadlineMs: FRESH_QUOTE_DEADLINE_MS });
        return quotes.get(mint) ?? null;
      } catch (err) {
        logger.warn("FDSA fresh quote failed", { error: String(err) });
        return null;
      }
    },
  };
}

let marketSource: FdsaMarketSource | null = null;

/** Sets where FDSA's briefs take their seconds-old quotes from (index.ts, from the scan's Jupiter client). */
export function setFdsaMarketSource(source: FdsaMarketSource | null): void {
  marketSource = source;
}

/** A quote for the briefs, or null: without a source, on a failure, or past the deadline. Never throws. */
export async function fdsaFreshQuote(mint: string): Promise<FreshQuote | null> {
  if (!marketSource) return null;
  try {
    return await marketSource.freshQuote(mint);
  } catch (err) {
    logger.warn("FDSA fresh quote failed", { error: String(err) });
    return null;
  }
}

/** Whether FDSA may call at all: switched on and a key to call with. The desk's Resume is checked per alert. */
export function fdsaEnabled(env: Pick<Env, "FDSA_ENABLED" | "ANTHROPIC_API_KEY">): boolean {
  return env.FDSA_ENABLED && anthropicConfigured(env as Env);
}

// ── Desk state ────────────────────────────────────────────────────────────

interface DeskState {
  running: boolean;
  maxSignalAgeSeconds: number;
}
const DESK_CACHE_MS = 10_000;
let deskCache: { at: number; state: DeskState } | null = null;

/** The desk's running flag and freshness window, read at most every 10 s. No desk row = not running. */
async function deskState(): Promise<DeskState> {
  if (deskCache && Date.now() - deskCache.at < DESK_CACHE_MS) return deskCache.state;
  const desk = await prisma.fdsaDesk.findUnique({
    where: { id: FDSA_DESK_ID },
    select: { running: true, config: true },
  });
  const state = {
    running: desk?.running ?? false,
    maxSignalAgeSeconds: readFdsaDeskConfig(desk?.config).maxSignalAgeSeconds,
  };
  deskCache = { at: Date.now(), state };
  return state;
}

// ── The screen's shortlist line ───────────────────────────────────────────

/** The day of screens the relative line ranks against, and the fewest it needs to rank at all. */
const SCREEN_LINE_WINDOW_MS = 24 * 3_600_000;
const SCREEN_LINE_MIN_SAMPLE = 50;
const SCREEN_LINE_CACHE_MS = 5 * 60_000;
let screenLineCache: { at: number; line: number; ranked: boolean } | null = null;

/**
 * Where a screen score is shortlisted from (owner decision 2026-11-01). The fixed 0.7 line
 * shortlisted none of the first 233 alerts: Haiku's scores sat at 0.08-0.35, with sound reasons,
 * so the screen never handed Opus anything to decide. The line is now relative: the score level
 * whose shortlist (every score at or above it) comes nearest to FDSA_SCREEN_SHORTLIST_PCT percent
 * of the last day's model screens.
 *
 * Scores come in coarse steps (0.08, 0.12, 0.30...; Opus's odds in 0.12, 0.15, 0.20), so a tie
 * at the line is a whole block of alerts. Until 2026-11-02 a tie counted against the share, never
 * past it, and the decide's line starved the desk: with a 20% share over 40 decides (8 allowed),
 * the odds ran 0.25 x1, 0.22 x1, 0.21 x1, 0.20 x9, so the line sat at 0.21-0.22 and 0-3 decides
 * traded instead of 8 (FDSA AI audit 2026-11-02). Now the level nearest the share wins, over or
 * under (0.20 there: 12 trades, the nearest to 8), and an even distance goes to the fuller
 * shortlist. The top score alone, over the share, is still the line, so the best of the day
 * always reaches the next stage.
 *
 * Fixed at FDSA_SCREEN_MIN_SCORE when the share is 0, or while fewer than 50 model screens are
 * on record to rank against. Read at most every 5 minutes.
 */
export function screenLineFrom(counts: readonly { score: number; n: number }[], pct: number): number | null {
  const total = counts.reduce((s, c) => s + c.n, 0);
  if (total === 0) return null;
  const allowed = (total * pct) / 100;
  const desc = [...counts].sort((a, b) => b.score - a.score);
  let line = desc[0]!.score;
  let best = Infinity;
  let atOrAbove = 0;
  for (const c of desc) {
    atOrAbove += c.n;
    const distance = Math.abs(atOrAbove - allowed);
    if (distance > best) break;
    best = distance;
    line = c.score;
  }
  return line;
}

/**
 * The screen's line, ranked on the source's own scale (FDSA_SCREEN_SOURCE): Haiku's odds against
 * the last day's Haiku screens (the model's own answers only: not the guard's drops, failed calls
 * or unusable answers), or the scanner model's calibrated odds against the last day's curated
 * alerts that carry one - a pool that is full from the first minute, so the model-score screen
 * never waits a day on the fixed line.
 */
export async function screenLine(
  env: Pick<
    Env,
    "FDSA_SCREEN_MIN_SCORE" | "FDSA_SCREEN_SHORTLIST_PCT" | "FDSA_SCREEN_SOURCE" | "FDSA_SCREEN_MODEL"
  >,
): Promise<{ line: number; ranked: boolean }> {
  const fixed = { line: env.FDSA_SCREEN_MIN_SCORE, ranked: false };
  if (env.FDSA_SCREEN_SHORTLIST_PCT <= 0) return fixed;
  if (screenLineCache && Date.now() - screenLineCache.at < SCREEN_LINE_CACHE_MS) return screenLineCache;
  const since = new Date(Date.now() - SCREEN_LINE_WINDOW_MS);
  let counts: { score: number; n: number }[];
  if (env.FDSA_SCREEN_SOURCE === "model") {
    const rows = await prisma.curatedAlert.groupBy({
      by: ["calibratedPct"],
      where: { createdAt: { gt: since, lte: new Date() }, calibratedPct: { not: null } },
      _count: { _all: true },
    });
    counts = rows.flatMap((r) =>
      r.calibratedPct === null
        ? []
        : [{ score: Math.min(1, Math.max(0, r.calibratedPct / 100)), n: r._count._all }],
    );
  } else {
    const rows = await prisma.fdsaReview.groupBy({
      by: ["score"],
      where: {
        stage: "screen",
        createdAt: { gt: since, lte: new Date() },
        score: { not: null },
        error: null,
        model: env.FDSA_SCREEN_MODEL,
      },
      _count: { _all: true },
    });
    counts = rows.flatMap((r) => (r.score === null ? [] : [{ score: r.score, n: r._count._all }]));
  }
  const total = counts.reduce((s, c) => s + c.n, 0);
  const ranked =
    total >= SCREEN_LINE_MIN_SAMPLE ? screenLineFrom(counts, env.FDSA_SCREEN_SHORTLIST_PCT) : null;
  const state = ranked === null ? fixed : { line: ranked, ranked: true };
  screenLineCache = { at: Date.now(), ...state };
  return state;
}

// ── The decide's trade line ───────────────────────────────────────────────

const TRADE_LINE_MIN_SAMPLE = 20;
/** How far back a thin day reaches for its newest TRADE_LINE_MIN_SAMPLE decides. */
const TRADE_LINE_THIN_DAY_WINDOW_MS = 7 * SCREEN_LINE_WINDOW_MS;
let tradeLineCache: { at: number; line: number; ranked: boolean } | null = null;

/**
 * Where a decide's probability2x trades from (owner decision 2026-11-01). Opus put every decide
 * at 12-20% against the fixed 50% bar, under the pool's own ~22%, so nothing ever traded. With
 * FDSA_TRADE_TOP_PCT set the desk paper-trades the decides its odds rank highest: the lowest
 * probability2x whose trades come nearest to that share of the last day's usable decides (ties at
 * the line go whichever way is nearer, as the screen's line; see screenLineFrom). Fixed at FDSA_TRADE_MIN_P2X when the share is 0, or
 * while fewer than 20 decides are on record. Read at most every 5 minutes.
 *
 * A day with fewer than 20 usable decides ranks on the newest 20 of the last week instead (owner
 * decision 2026-12-04). The fixed bar was meant for a desk with no record yet, but it also caught
 * a desk with a long one: from 2026-12-01 02:41 to 12-03 17:03 UTC a bad key failed every decide,
 * the day's usable decides fell to none, and after the key was replaced the desk made about 12 a
 * day - under 20, so the line stayed at 50% against odds of 9-24% and nothing traded for three
 * days with no way back (live audit 2026-12-04). Only a desk with under 20 usable decides in a
 * week is on the fixed bar now.
 */
export async function tradeLine(
  env: Pick<Env, "FDSA_TRADE_MIN_P2X" | "FDSA_TRADE_TOP_PCT">,
): Promise<{ line: number; ranked: boolean }> {
  const fixed = { line: env.FDSA_TRADE_MIN_P2X, ranked: false };
  if (env.FDSA_TRADE_TOP_PCT <= 0) return fixed;
  if (tradeLineCache && Date.now() - tradeLineCache.at < SCREEN_LINE_CACHE_MS) return tradeLineCache;
  const rows = await prisma.fdsaReview.groupBy({
    by: ["probability2x"],
    where: {
      stage: "decide",
      createdAt: { gt: new Date(Date.now() - SCREEN_LINE_WINDOW_MS), lte: new Date() },
      probability2x: { not: null },
      error: null,
    },
    _count: { _all: true },
  });
  const counts = rows.flatMap((r) =>
    r.probability2x === null ? [] : [{ score: r.probability2x, n: r._count._all }],
  );
  const total = counts.reduce((s, c) => s + c.n, 0);
  let sample: readonly { score: number; n: number }[] | null = total >= TRADE_LINE_MIN_SAMPLE ? counts : null;
  if (sample === null) {
    const newest = await prisma.fdsaReview.findMany({
      where: {
        stage: "decide",
        createdAt: { gt: new Date(Date.now() - TRADE_LINE_THIN_DAY_WINDOW_MS), lte: new Date() },
        probability2x: { not: null },
        error: null,
      },
      orderBy: { createdAt: "desc" },
      take: TRADE_LINE_MIN_SAMPLE,
      select: { probability2x: true },
    });
    if (newest.length >= TRADE_LINE_MIN_SAMPLE) {
      sample = newest.flatMap((r) => (r.probability2x === null ? [] : [{ score: r.probability2x, n: 1 }]));
    }
  }
  const ranked = sample === null ? null : screenLineFrom(sample, env.FDSA_TRADE_TOP_PCT);
  const state = ranked === null ? fixed : { line: ranked, ranked: true };
  tradeLineCache = { at: Date.now(), ...state };
  return state;
}

// ── The scanner models behind an alert ────────────────────────────────────

/** The week of each seat's own graded calls its live record counts. */
const SEAT_RECORD_DAYS = 7;
const SEAT_RECORD_CACHE_MS = 15 * 60_000;
let seatRecordCache: { at: number; records: Map<string, FdsaSeatRecord> } | null = null;

/**
 * Every seat's live record on the goal metric: its curated calls of the last week whose verdict
 * is in (CuratedAlert.hit2xIn1h, the 15-minute win), and the wins. One query for all seats, read
 * at most every 15 minutes.
 */
async function seatRecords(): Promise<Map<string, FdsaSeatRecord>> {
  if (seatRecordCache && Date.now() - seatRecordCache.at < SEAT_RECORD_CACHE_MS)
    return seatRecordCache.records;
  const rows = await prisma.curatedAlert.groupBy({
    by: ["model", "hit2xIn1h"],
    where: {
      createdAt: { gt: new Date(Date.now() - SEAT_RECORD_DAYS * 86_400_000) },
      hit2xIn1h: { not: null },
      model: { not: null },
    },
    _count: { _all: true },
  });
  const records = new Map<string, FdsaSeatRecord>();
  for (const r of rows) {
    if (r.model === null) continue;
    const rec = records.get(r.model) ?? { wins: 0, graded: 0 };
    rec.graded += r._count._all;
    if (r.hit2xIn1h === true) rec.wins += r._count._all;
    records.set(r.model, rec);
  }
  seatRecordCache = { at: Date.now(), records };
  return records;
}

/**
 * The scanner models section for an alert's briefs (user ask 2026-11-01), or null when emission
 * didn't say which seat made it. A failed read of the records leaves them "no graded calls"
 * rather than holding the review.
 */
export async function fdsaModelContext(alert: FdsaAlert): Promise<FdsaModelContext | null> {
  if (!alert.seat) return null;
  const records = await seatRecords().catch((err: unknown) => {
    logger.warn("FDSA seat records failed", { error: String(err) });
    return new Map<string, FdsaSeatRecord>();
  });
  const seats = alert.agreement?.seats ?? [];
  return {
    alerting: {
      name: alert.seat.name,
      description: alert.seat.description,
      tier: alert.seat.tier,
      record: records.get(alert.seat.id) ?? null,
    },
    callers: seats.map((c) => ({ name: c.name, record: records.get(c.id) ?? null })),
    recordDays: SEAT_RECORD_DAYS,
  };
}

// ── Slots ─────────────────────────────────────────────────────────────────

/**
 * FDSA calls in flight at once (FDSA_MAX_IN_FLIGHT), screens, decides and revisions together, so
 * a busy cycle doesn't fire every alert into the key's rate limit. A revision waits at the front
 * of the line: an open position's check-in must never sit behind a backlog of new alerts.
 */
let inFlight = 0;
const waiting: (() => void)[] = [];

async function withSlot<T>(env: Env, urgent: boolean, fn: () => Promise<T>): Promise<T> {
  if (inFlight >= env.FDSA_MAX_IN_FLIGHT) {
    await new Promise<void>((resolve) => (urgent ? waiting.unshift(resolve) : waiting.push(resolve)));
  } else {
    inFlight += 1;
  }
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else inFlight -= 1;
  }
}

// ── Stats for the heartbeat ───────────────────────────────────────────────

const LATENCY_SAMPLES = 50;
interface Stats {
  enqueued: number;
  screened: number;
  shortlisted: number;
  decided: number;
  trades: number;
  passes: number;
  errors: number;
  vetoedByGuard: number;
  skippedBudget: number;
  skippedPaused: number;
  /** Trade verdicts that landed after the desk's maxSignalAgeSeconds: the desk won't buy them. */
  staleTrades: number;
  screenMs: number[];
  decideMs: number[];
  alertToVerdictMs: number[];
  lastError: string | null;
  lastErrorAt: string | null;
}
const emptyStats = (): Stats => ({
  enqueued: 0,
  screened: 0,
  shortlisted: 0,
  decided: 0,
  trades: 0,
  passes: 0,
  errors: 0,
  vetoedByGuard: 0,
  skippedBudget: 0,
  skippedPaused: 0,
  staleTrades: 0,
  screenMs: [],
  decideMs: [],
  alertToVerdictMs: [],
  lastError: null,
  lastErrorAt: null,
});
let stats = emptyStats();

function sample(list: number[], v: number): void {
  list.push(v);
  if (list.length > LATENCY_SAMPLES) list.shift();
}
function noteError(error: string): void {
  stats.errors += 1;
  stats.lastError = error.slice(0, 300);
  stats.lastErrorAt = new Date().toISOString();
}
const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? null;
};

/** Alerts enqueued and not yet finished, and the tokens among them (one review per token). */
const pending = new Set<Promise<unknown>>();
const pendingTokens = new Set<string>();

/** Test hook. */
export function resetFdsaReviews(): void {
  stats = emptyStats();
  deskCache = null;
  screenLineCache = null;
  tradeLineCache = null;
  seatRecordCache = null;
  pendingTokens.clear();
  pending.clear();
  inFlight = 0;
  waiting.length = 0;
}

/**
 * FDSA's line on the scan heartbeat (owner ask 2026-10-31: say when the cap stops reviews): on or
 * off, the desk's Resume, whether today's cap has stopped reviews, the queue, counts since this
 * process started and the latency a buy has to beat the signal's freshness with. Never throws.
 */
export async function fdsaHeartbeat(env: Env): Promise<Record<string, string | number | boolean | null>> {
  if (!fdsaEnabled(env)) return { enabled: false };
  const [desk, budget, line, trade] = await Promise.all([
    deskState().catch(() => null),
    readFdsaBudget(env).catch(() => null),
    screenLine(env).catch(() => null),
    tradeLine(env).catch(() => null),
  ]);
  return {
    enabled: true,
    running: desk?.running ?? null,
    reviewsStopped: (budget?.reviewsStopped ?? false) || fdsaReviewsHeld(),
    exitsStopped: budget?.exitsStopped ?? null,
    spentUsd: budget?.spentUsd ?? null,
    capUsd: budget?.capUsd ?? env.FDSA_DAILY_BUDGET_USD,
    queued: pending.size,
    inFlight,
    // Since this process started.
    enqueued: stats.enqueued,
    screened: stats.screened,
    shortlisted: stats.shortlisted,
    decided: stats.decided,
    trades: stats.trades,
    passes: stats.passes,
    errors: stats.errors,
    vetoedByGuard: stats.vetoedByGuard,
    skippedBudget: stats.skippedBudget,
    skippedPaused: stats.skippedPaused,
    staleTrades: stats.staleTrades,
    // Over the last 50 calls of each.
    screenP50Ms: median(stats.screenMs),
    decideP50Ms: median(stats.decideMs),
    alertToVerdictP50Ms: median(stats.alertToVerdictMs),
    alertToVerdictMaxMs: stats.alertToVerdictMs.length > 0 ? Math.max(...stats.alertToVerdictMs) : null,
    maxSignalAgeSeconds: desk?.maxSignalAgeSeconds ?? null,
    // What the screen is, the score it needs to shortlist now, and whether that is ranked on the last day.
    screenSource: env.FDSA_SCREEN_SOURCE,
    // What buys: the Opus decide, the screen alone, or the screen with Opus's exit plans (FDSA_ENTRY_SOURCE).
    entrySource: env.FDSA_ENTRY_SOURCE,
    screenLine: line?.line ?? null,
    screenLineRanked: line?.ranked ?? null,
    // The 2x odds a decide needs to trade now, and whether it is ranked on the last day.
    tradeLine: trade?.line ?? null,
    tradeLineRanked: trade?.ranked ?? null,
    lastError: stats.lastError,
    lastErrorAt: stats.lastErrorAt,
  };
}

// ── The call ──────────────────────────────────────────────────────────────

interface CallSpec {
  stage: FdsaStage;
  source: FdsaSpendSource;
  model: string;
  effort: Env["FDSA_DECIDE_EFFORT"];
  timeoutMs: number;
  system: string;
  brief: string;
  schema: z.ZodType;
}

/** One call's result: the raw answer for the stage's reader, plus what the row records. */
export interface FdsaCallResult {
  raw: unknown;
  meta: FdsaAnswerMeta;
  /** A failed call (timeout, API error); raw is null then. */
  error: string | null;
  answeredBy: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  costUsd: number;
  latencyMs: number;
}

/** The JSON in a response's last text block (a fallback's cut-off first answer comes before it), or null. */
export function lastTextJson(content: readonly { type: string; text?: string }[]): unknown {
  const text = content.filter((b) => b.type === "text" && typeof b.text === "string").at(-1)?.text;
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * One FDSA call: reserve out of FDSA's cap, call with structured output, settle to the real cost.
 * Null when the budget turned it away (no call made). Never throws: a failed call comes back with
 * its error, and the stage's reader turns it into a pass.
 */
async function callFdsa(env: Env, spec: CallSpec): Promise<FdsaCallResult | null> {
  const reservation = await reserveFdsaSpend(env, spec.source, estimateCallUsd(spec.source, spec.model));
  if (!reservation) return null;
  // Haikus take no server-side fallback, and Haiku 4.5 no effort setting (as ai/textScorer.ts);
  // the other current models take both - a declined call is re-run on a fallback model inside the
  // same request, and `answeredBy` records who answered. Adaptive thinking on every current model,
  // its depth set by the stage's effort (decision 1: the screen low, the decide medium).
  const haiku = spec.model.startsWith("claude-haiku");
  const noEffort = spec.model.startsWith("claude-haiku-4");
  const startedAt = Date.now();
  try {
    const response = await anthropicClient(env).beta.messages.create(
      {
        model: spec.model,
        max_tokens: spec.stage === "screen" ? 4_000 : 16_000,
        ...(haiku ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
        thinking: { type: "adaptive" },
        // Fixed per stage (no per-call value in it), so it is the stable prefix worth caching.
        system: [{ type: "text", text: spec.system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: spec.brief }],
        output_config: {
          ...(noEffort ? {} : { effort: spec.effort }),
          format: betaZodOutputFormat(spec.schema),
        },
      },
      // No retry: a retried timeout bills twice against one reservation (ai/client.ts).
      { maxRetries: 0, timeout: spec.timeoutMs },
    );
    const latencyMs = Date.now() - startedAt;
    const costUsd = responseCostUsd(spec.model, response);
    await settleAiSpend(reservation, costUsd, spec.source);
    return {
      raw: response.stop_reason === "refusal" ? null : lastTextJson(response.content),
      meta: { stopReason: response.stop_reason ?? null },
      error: null,
      answeredBy: response.model !== spec.model ? response.model : null,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      cacheReadTokens: response.usage.cache_read_input_tokens ?? null,
      cacheWriteTokens: response.usage.cache_creation_input_tokens ?? null,
      costUsd,
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const costUsd = failedCallCostUsd(err, reservation);
    await settleAiSpend(reservation, costUsd);
    const error = describeAnthropicError(err);
    logger.warn("FDSA call failed", { stage: spec.stage, error });
    return {
      raw: null,
      meta: { stopReason: null },
      error,
      answeredBy: null,
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      costUsd,
      latencyMs,
    };
  }
}

// ── Storage ───────────────────────────────────────────────────────────────

interface RowBase {
  tokenId: string;
  candidateOutcomeId: string | null;
  curatedAlertId: string | null;
  positionId?: string | null;
  alertAt: Date;
  anchorPriceUsd: number;
  anchorMcapUsd: number;
}

/** Writes one FdsaReview row; null when another process already wrote this token's stage (dedupeKey). */
async function storeReview(
  base: RowBase,
  stage: FdsaStage,
  model: string,
  effort: string,
  brief: string,
  call: FdsaCallResult | null,
  verdict: Partial<Prisma.FdsaReviewUncheckedCreateInput>,
  error: string | null,
  refused: boolean,
  promptVersion: string = FDSA_PROMPT_VERSIONS[stage],
): Promise<string | null> {
  try {
    const row = await prisma.fdsaReview.create({
      data: {
        ...base,
        positionId: base.positionId ?? null,
        stage,
        dedupeKey: fdsaReviewDedupeKey(base.tokenId, stage),
        model,
        answeredBy: call?.answeredBy ?? null,
        effort,
        promptVersion,
        playbookId: null,
        brief,
        ...verdict,
        error,
        refused,
        inputTokens: call?.inputTokens ?? null,
        outputTokens: call?.outputTokens ?? null,
        cacheReadTokens: call?.cacheReadTokens ?? null,
        cacheWriteTokens: call?.cacheWriteTokens ?? null,
        costUsd: call?.costUsd ?? null,
        latencyMs: call?.latencyMs ?? 0,
      },
      select: { id: true },
    });
    return row.id;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      logger.info("FDSA review already stored by another process", { tokenId: base.tokenId, stage });
      return null;
    }
    throw err;
  }
}

/** The error column: the call's own failure, else what made its answer unusable. */
const errorOf = (call: FdsaCallResult, read: { error: string | null }) => call.error ?? read.error;

// ── The pipeline ──────────────────────────────────────────────────────────

/**
 * Hands one emitted alert to FDSA, detached: returns at once, and the review runs in the
 * background (drainFdsaReviews waits for it at shutdown). One per token - another seat's alert on
 * the same coin, here or stored, is skipped. Does nothing while FDSA is off.
 */
export function enqueueFdsaAlert(alert: FdsaAlert, env: Env): void {
  if (!fdsaEnabled(env) || pendingTokens.has(alert.tokenId)) return;
  pendingTokens.add(alert.tokenId);
  stats.enqueued += 1;
  const p = reviewFdsaAlert(alert, env)
    .catch((err: unknown) => {
      noteError(String(err));
      logger.warn("FDSA review failed", { mint: alert.mint, error: String(err) });
    })
    .finally(() => {
      pending.delete(p);
      pendingTokens.delete(alert.tokenId);
    });
  pending.add(p);
}

/**
 * Waits up to `timeoutMs` for the FDSA reviews in flight to finish and write their rows - one cut
 * off is paid for and never recorded. Returns how many were still running when the wait ended.
 */
export async function drainFdsaReviews(timeoutMs: number): Promise<number> {
  if (pending.size === 0) return 0;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.allSettled([...pending]),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
  return pending.size;
}

export interface FdsaReviewOutcome {
  screen: FdsaScreenVerdict | null;
  decide: FdsaDecideVerdict | null;
  /** The decide row, when one was written. */
  decideReviewId: string | null;
  /** Why it stopped short of a decide, when it did. */
  stoppedAt: "off" | "paused" | "already-reviewed" | "budget" | "guard" | "dropped" | null;
}

/**
 * Screens one alert and, when it is shortlisted, decides it. Awaitable for tests; emission goes
 * through enqueueFdsaAlert. Throws only on a database failure.
 */
export async function reviewFdsaAlert(alert: FdsaAlert, env: Env): Promise<FdsaReviewOutcome> {
  const out = (stoppedAt: FdsaReviewOutcome["stoppedAt"]): FdsaReviewOutcome => ({
    screen: null,
    decide: null,
    decideReviewId: null,
    stoppedAt,
  });
  if (!fdsaEnabled(env)) return out("off");
  // Paused (or never resumed): no reviews of new alerts - the desk's Resume is what turns them on.
  const desk = await deskState();
  if (!desk.running) {
    stats.skippedPaused += 1;
    return out("paused");
  }
  const screenKey = fdsaReviewDedupeKey(alert.tokenId, "screen");
  if (
    screenKey &&
    (await prisma.fdsaReview.findUnique({ where: { dedupeKey: screenKey }, select: { id: true } }))
  )
    return out("already-reviewed");

  const anchor = decisionAnchor(alert.scored);
  const base: RowBase = {
    tokenId: alert.tokenId,
    candidateOutcomeId: alert.candidateOutcomeId,
    curatedAlertId: alert.curatedAlertId,
    alertAt: alert.alertAt,
    anchorPriceUsd: anchor.priceUsd,
    anchorMcapUsd: anchor.marketCapUsd,
  };
  // The screen reads the reviewer's brief without its comparables: the cheap first look, with the
  // scanner models behind the alert after it.
  const models = await fdsaModelContext(alert);
  const screenBrief = [
    buildAiReviewBrief(alert.scored, alert.decision),
    ...(models ? [``, ...fdsaModelLines(models)] : []),
  ].join("\n");

  // Launcher text written to steer a model is a drop on its own, decided here so the model is
  // never the only check against it - the reviewer's own guard (core's launcherTextInstructs).
  if (launcherTextInstructs(alert.scored)) {
    stats.vetoedByGuard += 1;
    const reason = "The token's name, symbol or description is written to instruct an AI, so it is dropped.";
    await storeReview(
      base,
      "screen",
      LAUNCHER_TEXT_GUARD_MODEL,
      "none",
      screenBrief,
      null,
      { decision: "drop", score: 0, reasoning: reason },
      null,
      false,
    );
    return { ...out("guard"), screen: { decision: "drop", score: 0, reason } };
  }

  // The model-score screen (owner decision 2026-11-02): the scanner model's own calibrated odds,
  // ranked against the last day's alerts, with no call. Stored as a screen row under its own
  // sentinel model and version, so the tab's record reads it apart from Haiku's.
  if (env.FDSA_SCREEN_SOURCE === "model") {
    const { line } = await screenLine(env);
    const verdict = readFdsaModelScreen(curatorProbabilityOf(alert.decision), line);
    stats.screened += 1;
    await storeReview(
      base,
      "screen",
      FDSA_MODEL_SCREEN_MODEL,
      "none",
      screenBrief,
      null,
      { decision: verdict.decision, score: verdict.score, reasoning: verdict.reason },
      null,
      false,
      FDSA_MODEL_SCREEN_VERSION,
    );
    if (verdict.decision !== "shortlist") return { ...out("dropped"), screen: verdict };
    stats.shortlisted += 1;
    const decided = await enterFdsaAlert(alert, env, base, desk, verdict, models);
    return { screen: verdict, ...decided };
  }

  const screenCall = await withSlot(env, false, () =>
    callFdsa(env, {
      stage: "screen",
      source: "fdsa-screen",
      model: env.FDSA_SCREEN_MODEL,
      effort: env.FDSA_SCREEN_EFFORT,
      timeoutMs: env.FDSA_SCREEN_TIMEOUT_MS,
      system: FDSA_SCREEN_SYSTEM_PROMPT,
      brief: screenBrief,
      schema: FdsaScreenAnswerSchema,
    }),
  );
  if (!screenCall) {
    stats.skippedBudget += 1;
    return out("budget");
  }
  const { line } = await screenLine(env);
  const screen = readFdsaScreenAnswer(screenCall.raw, screenCall.meta, line);
  stats.screened += 1;
  sample(stats.screenMs, screenCall.latencyMs);
  const screenError = errorOf(screenCall, screen);
  if (screenCall.error) noteError(screenCall.error);
  await storeReview(
    base,
    "screen",
    env.FDSA_SCREEN_MODEL,
    env.FDSA_SCREEN_EFFORT,
    screenBrief,
    screenCall,
    // A failed call stores no decision (the column's "the call failed"); an unusable answer stores "drop".
    screenCall.error
      ? {}
      : { decision: screen.verdict.decision, score: screen.verdict.score, reasoning: screen.verdict.reason },
    screenError,
    screen.refused,
  );
  if (screen.verdict.decision !== "shortlist") return { ...out("dropped"), screen: screen.verdict };
  stats.shortlisted += 1;

  const decided = await enterFdsaAlert(alert, env, base, desk, screen.verdict, models);
  return { screen: screen.verdict, ...decided };
}

/**
 * What a shortlisted alert goes to (FDSA_ENTRY_SOURCE): the decide stage, straight to a buy, or a
 * buy whose exit plan the decide call writes ("screen-plan").
 */
function enterFdsaAlert(
  alert: FdsaAlert,
  env: Env,
  base: RowBase,
  desk: DeskState,
  screen: FdsaScreenVerdict,
  models: FdsaModelContext | null,
): Promise<Omit<FdsaReviewOutcome, "screen">> {
  if (env.FDSA_ENTRY_SOURCE === "screen") return buyFromScreen(alert, base, screen);
  return decideFdsaAlert(alert, env, base, desk, screen, models, env.FDSA_ENTRY_SOURCE === "screen-plan");
}

/**
 * A shortlisted alert bought with no decide call (owner decision 2026-11-28, program audit AI-1):
 * the desk buys "trade" decide rows, so this writes one, under the scanner model's sentinel and its
 * own version, with the screen's odds and the desk's default exit plan. No call, no cost, and
 * nothing waits: the row is there for the next paper pass.
 */
async function buyFromScreen(
  alert: FdsaAlert,
  base: RowBase,
  screen: FdsaScreenVerdict,
): Promise<Omit<FdsaReviewOutcome, "screen">> {
  const v: FdsaDecideVerdict = {
    decision: "trade",
    probability2x: screen.score,
    probability4x: 0,
    conviction: 0,
    exitPlan: FDSA_DEFAULT_EXIT_PLAN,
    reasoning:
      "Bought on the screen alone: the alert is in the top share of the last day's by the scanner model's odds. No decide call was made; the exit plan is the desk's default.",
    risks: [],
  };
  stats.decided += 1;
  stats.trades += 1;
  sample(stats.alertToVerdictMs, Date.now() - alert.alertAt.getTime());
  const id = await storeReview(
    base,
    "decide",
    FDSA_MODEL_SCREEN_MODEL,
    "none",
    // The decide brief is the call's input; with no call there is none to keep.
    "",
    null,
    {
      decision: v.decision,
      probability2x: v.probability2x,
      exitPlan: v.exitPlan as unknown as Prisma.InputJsonObject,
      reasoning: v.reasoning,
      risks: v.risks,
    },
    null,
    false,
    FDSA_SCREEN_ENTRY_VERSION,
  );
  logger.info("FDSA bought from the screen", { mint: alert.mint, score: screen.score });
  return { decide: v, decideReviewId: id, stoppedAt: null };
}

/**
 * The decide stage on a shortlisted alert. With `buyEvery` ("screen-plan"), the screen has already
 * bought it: the call only writes the exit plan, every answer is read as a trade (the ranked
 * reading at a line of 0, which falls back to the default plan when the answer's plan is unusable),
 * and a failed call or a spent budget still buys, on the default plan.
 */
async function decideFdsaAlert(
  alert: FdsaAlert,
  env: Env,
  base: RowBase,
  desk: DeskState,
  screen: FdsaScreenVerdict,
  models: FdsaModelContext | null,
  buyEvery = false,
): Promise<Omit<FdsaReviewOutcome, "screen">> {
  // The 20 nearest graded past calls, as the reviewer's shadow reviews see them: only rows whose
  // outcome was knowable at the alert, since this runs detached after it. Beside them, a
  // seconds-old quote: the brief's figures are the alert's, and by now (a screen, a queue) the
  // price has moved, so the model is told how old they are and where the price stands.
  const [comparables, quote] = await Promise.all([
    comparablesFor(alert.scored, env, alert.alertAt),
    fdsaFreshQuote(alert.mint),
  ]);
  const brief = buildFdsaDecideBrief(alert.scored, alert.decision, comparables, {
    alertAt: alert.alertAt,
    now: new Date(),
    anchorPriceUsd: base.anchorPriceUsd,
    quote,
    agreement: alert.agreement ?? null,
    screen: { score: screen.score, reason: screen.reason },
    models,
  });
  const call = await withSlot(env, false, () =>
    callFdsa(env, {
      stage: "decide",
      source: "fdsa-decide",
      model: env.FDSA_DECIDE_MODEL,
      effort: env.FDSA_DECIDE_EFFORT,
      timeoutMs: env.FDSA_DECIDE_TIMEOUT_MS,
      // Fixed per process: the bar and the share are env values, so the prefix is one cached string.
      system: fdsaDecideSystemPrompt(env.FDSA_TRADE_MIN_P2X, env.FDSA_TRADE_TOP_PCT),
      brief,
      schema: FdsaDecideAnswerSchema,
    }),
  );
  if (!call) {
    stats.skippedBudget += 1;
    if (buyEvery) return buyFromScreen(alert, base, screen);
    return { decide: null, decideReviewId: null, stoppedAt: "budget" };
  }
  const bar = buyEvery ? { line: 0 } : await tradeLine(env);
  const read: FdsaRead<FdsaDecideVerdict> = readFdsaDecideAnswer(call.raw, call.meta, bar.line, {
    ranked: buyEvery || env.FDSA_TRADE_TOP_PCT > 0,
  });
  // Under "screen-plan" a failed or unusable answer still buys, on the default plan; its odds are
  // not kept, since the call gave none.
  const unanswered = buyEvery && read.verdict.decision !== "trade";
  const v: FdsaDecideVerdict = unanswered
    ? { ...read.verdict, decision: "trade", exitPlan: FDSA_DEFAULT_EXIT_PLAN }
    : read.verdict;
  stats.decided += 1;
  sample(stats.decideMs, call.latencyMs);
  if (call.error) noteError(call.error);
  // End to end, alert to verdict: a buy has to reach the paper pass inside the desk's
  // maxSignalAgeSeconds, so a verdict that lands later is recorded but never bought.
  const alertToVerdictMs = Date.now() - alert.alertAt.getTime();
  sample(stats.alertToVerdictMs, alertToVerdictMs);
  if (v.decision === "trade") {
    stats.trades += 1;
    if (alertToVerdictMs > desk.maxSignalAgeSeconds * 1000) {
      stats.staleTrades += 1;
      logger.warn("FDSA trade verdict landed after the signal went stale - the desk will not buy it", {
        mint: alert.mint,
        alertToVerdictMs,
        maxSignalAgeSeconds: desk.maxSignalAgeSeconds,
      });
    }
  } else {
    stats.passes += 1;
  }
  const id = await storeReview(
    base,
    "decide",
    env.FDSA_DECIDE_MODEL,
    env.FDSA_DECIDE_EFFORT,
    brief,
    call,
    unanswered
      ? { decision: v.decision, exitPlan: v.exitPlan as unknown as Prisma.InputJsonObject }
      : call.error
        ? {}
        : {
            decision: v.decision,
            probability2x: v.probability2x,
            probability4x: v.probability4x,
            conviction: v.conviction,
            exitPlan: v.exitPlan ? (v.exitPlan as unknown as Prisma.InputJsonObject) : Prisma.DbNull,
            reasoning: v.reasoning,
            risks: v.risks,
          },
    errorOf(call, read),
    read.refused,
  );
  logger.info("FDSA decided", {
    mint: alert.mint,
    decision: v.decision,
    probability2x: v.probability2x,
    callMs: call.latencyMs,
    alertToVerdictMs,
    error: errorOf(call, read),
  });
  return { decide: v, decideReviewId: id, stoppedAt: null };
}

// ── Exit revisions ────────────────────────────────────────────────────────

/** What a revision call needs about the position it revises (FdsaPosition and its alert). */
export interface FdsaRevisionRequest extends FdsaReviseBriefInput {
  positionId: string;
  tokenId: string;
  candidateOutcomeId: string | null;
  curatedAlertId: string | null;
  alertAt: Date;
  anchorPriceUsd: number;
  anchorMcapUsd: number;
}

export interface FdsaRevisionResult {
  /** The FdsaReview row (stage "revise") the call was stored as. */
  reviewId: string | null;
  /**
   * "keep" or "revise" with the model's proposal, NOT yet applied: the desk applies it with
   * applyFdsaRevision (core's exitPlan.ts), which clamps it again and holds the stop at or above
   * the position's floor. Anything unusable reads as "keep", with the error.
   */
  read: FdsaRead<FdsaReviseVerdict>;
}

/**
 * Asks Claude whether to revise an open position's exit plan at a named trigger (decision 3). For
 * the desk's trigger handling, off the per-tick path: null when FDSA is off or the cap turned it
 * away (no call), else the stored, read answer. Never throws - an outage or a database failure is
 * logged and returns null, and the running plan stays in force. Waits at the front of the line.
 */
export async function reviseFdsaPlan(env: Env, req: FdsaRevisionRequest): Promise<FdsaRevisionResult | null> {
  if (!fdsaEnabled(env)) return null;
  try {
    const brief = buildFdsaReviseBrief(req);
    const call = await withSlot(env, true, () =>
      callFdsa(env, {
        stage: "revise",
        source: "fdsa-exit",
        model: env.FDSA_REVISION_MODEL,
        effort: env.FDSA_REVISION_EFFORT,
        timeoutMs: env.FDSA_REVISION_TIMEOUT_MS,
        system: FDSA_REVISE_SYSTEM_PROMPT,
        brief,
        schema: FdsaReviseAnswerSchema,
      }),
    );
    if (!call) return null;
    const read = readFdsaReviseAnswer(call.raw, call.meta);
    if (call.error) noteError(call.error);
    const reviewId = await storeReview(
      {
        tokenId: req.tokenId,
        candidateOutcomeId: req.candidateOutcomeId,
        curatedAlertId: req.curatedAlertId,
        positionId: req.positionId,
        alertAt: req.alertAt,
        anchorPriceUsd: req.anchorPriceUsd,
        anchorMcapUsd: req.anchorMcapUsd,
      },
      "revise",
      env.FDSA_REVISION_MODEL,
      env.FDSA_REVISION_EFFORT,
      brief,
      call,
      call.error
        ? {}
        : {
            decision: read.verdict.action,
            exitPlan:
              read.verdict.proposed !== null
                ? (read.verdict.proposed as Prisma.InputJsonObject)
                : Prisma.DbNull,
            reasoning: read.verdict.reason,
          },
      errorOf(call, read),
      read.refused,
    );
    return { reviewId, read };
  } catch (err) {
    noteError(String(err));
    logger.warn("FDSA revision failed - the running plan stays", {
      positionId: req.positionId,
      error: String(err),
    });
    return null;
  }
}
