import { prisma, CANDIDATE_FEATURE_NAMES, TRADE_FLOW_FEATURES } from "@trenchscanner/core";

/**
 * Every recorded model input against its own normal fill (logging review 2026-11-29). The training
 * run's fill-rate alarm (runGuard.ts) watches only the inputs the learners read, within its own
 * window, and /stats/features lists two dozen inputs that are dead by design beside any that just
 * broke - so holderGrowthPct, holderGrowth10mPct and pathHolderSlope10m went dead with nothing
 * saying so until the daily check-in read the list by hand. Here each input's last few hours are
 * compared with the same inputs a week earlier: an input that is always dead is dead in both and
 * is never told, one that broke is told within the hour.
 */

/** How often the fills are read. One jsonb_each over the two windows' rows: kept off every minute. */
export const INPUT_WATCH_EVERY_MS = 60 * 60_000;
/** The recent window, and the reference window (as long, ending REFERENCE_AGO_MS before now). */
export const INPUT_RECENT_MS = 6 * 3_600_000;
export const INPUT_REFERENCE_MS = 24 * 3_600_000;
export const INPUT_REFERENCE_AGO_MS = 7 * 24 * 3_600_000;
/** Each window is judged only on at least this many rows (a quiet market or a restored database). */
export const INPUT_MIN_ROWS = 200;
/** An input filled on at least this share of the reference rows is judged, in percent. */
export const INPUT_MIN_REFERENCE_PCT = 20;
/** Dead when its recent fill is under this share of its reference fill (runGuard's FILL_DROP_RATIO). */
export const INPUT_DROP_RATIO = 0.4;
/** Back to life when its recent fill is at least this share of the fill it had when it died. */
export const INPUT_RECOVER_RATIO = 0.7;
/** An all-zero input is judged on at least this many filled rows in each window. */
const INPUT_MIN_FILLED = 50;
/** Its zero share on the reference rows must be under this for all zeros to mean a broken read. */
const INPUT_USUAL_ZERO_MAX = 0.9;
/** Inputs whose 0 follows the clock (the weekend flag reads 0 all week), never judged on zeros. */
const ZERO_IS_NORMAL: ReadonlySet<string> = new Set(["ctxWeekend", "ctxHourSin", "ctxHourCos"]);
/** PumpPortal's order flow: off by the owner's choice (2026-10-05), so its absence is not a break. */
const NOT_WATCHED: ReadonlySet<string> = new Set<string>(TRADE_FLOW_FEATURES);

export interface InputFill {
  feature: string;
  /** Rows the input was a number on, and of those, the rows it was 0 on. */
  present: number;
  zeros: number;
}

export interface InputWindow {
  rows: number;
  fills: ReadonlyMap<string, InputFill>;
}

export interface InputWatchState {
  checkedAt: string | null;
  /** The inputs told dead, with their reference fill (percent) when they died. */
  dead: Record<string, number>;
}

export interface InputWatchProblem {
  key: string;
  text: string;
}

const pct = (n: number, d: number) => (d > 0 ? (n / d) * 100 : 0);
const round = (v: number) => Math.round(v * 10) / 10;

/**
 * Pure: the inputs dead now. An input already told dead stays dead until it recovers to
 * INPUT_RECOVER_RATIO of the fill it died from - by then a week-old reference may itself be from
 * after the break, and must not clear it.
 */
export function findDeadInputs(
  recent: InputWindow,
  reference: InputWindow,
  previous: Record<string, number>,
  features: readonly string[] = CANDIDATE_FEATURE_NAMES,
): { dead: Record<string, number>; texts: Record<string, string> } {
  const dead: Record<string, number> = {};
  const texts: Record<string, string> = {};
  // Too few rows to say anything: what was dead stays as it was, nothing new is judged.
  if (recent.rows < INPUT_MIN_ROWS) return { dead: { ...previous }, texts: {} };
  for (const feature of features) {
    if (NOT_WATCHED.has(feature)) continue;
    const now = recent.fills.get(feature);
    const nowPct = pct(now?.present ?? 0, recent.rows);
    const nowZeroShare = now && now.present > 0 ? now.zeros / now.present : null;
    const was = previous[feature];
    if (was !== undefined) {
      const allZero = nowZeroShare === 1 && !ZERO_IS_NORMAL.has(feature);
      if (nowPct < was * INPUT_RECOVER_RATIO || allZero) {
        dead[feature] = was;
        texts[feature] =
          `${feature} is still dead: ${round(nowPct)}% of the last 6 h's rows${allZero ? ", all 0" : ""} against ${round(was)}%`;
      }
      continue;
    }
    if (reference.rows < INPUT_MIN_ROWS) continue;
    const ref = reference.fills.get(feature);
    const refPct = pct(ref?.present ?? 0, reference.rows);
    if (refPct < INPUT_MIN_REFERENCE_PCT) continue;
    if (nowPct < refPct * INPUT_DROP_RATIO) {
      dead[feature] = round(refPct);
      texts[feature] =
        `${feature} went dead: ${round(nowPct)}% of the last 6 h's rows against ${round(refPct)}% a week ago`;
      continue;
    }
    // Present but always 0, where it usually isn't: a source that breaks often reports 0.
    if (
      !ZERO_IS_NORMAL.has(feature) &&
      now &&
      ref &&
      now.present >= INPUT_MIN_FILLED &&
      ref.present >= INPUT_MIN_FILLED &&
      now.zeros === now.present &&
      ref.zeros / ref.present < INPUT_USUAL_ZERO_MAX
    ) {
      dead[feature] = round(refPct);
      texts[feature] =
        `${feature} reads 0 on every one of the last 6 h's ${now.present} rows, against ${Math.round((ref.zeros / ref.present) * 100)}% zeros a week ago`;
    }
  }
  return { dead, texts };
}

/** The state as the heartbeat stores it: no arrays, so the dead inputs go as "name:pct,...". */
export function inputWatchMeta(state: InputWatchState | null): Record<string, string | null> | null {
  if (state === null) return null;
  return {
    checkedAt: state.checkedAt,
    dead: Object.entries(state.dead)
      .map(([f, p]) => `${f}:${p}`)
      .join(","),
  };
}

export function readInputWatchState(m: Record<string, unknown> | null): InputWatchState | null {
  if (!m) return null;
  const dead: Record<string, number> = {};
  if (typeof m.dead === "string") {
    for (const part of m.dead.split(",")) {
      const [f, p] = part.split(":");
      const n = Number(p);
      if (f && Number.isFinite(n)) dead[f] = n;
    }
  }
  return { checkedAt: typeof m.checkedAt === "string" ? m.checkedAt : null, dead };
}

/** Fills of every input on the rows banked in [since, until). */
async function readWindow(since: Date, until: Date): Promise<InputWindow> {
  const [count] = await prisma.$queryRaw<{ rows: bigint }[]>`
    SELECT count(*) AS rows FROM "CandidateOutcome"
    WHERE "anchorAt" >= ${since} AND "anchorAt" < ${until}`;
  const fills = await prisma.$queryRaw<{ feature: string; present: bigint; zeros: bigint }[]>`
    SELECT e.key AS feature,
           count(*) FILTER (WHERE jsonb_typeof(e.value) = 'number') AS present,
           count(*) FILTER (WHERE jsonb_typeof(e.value) = 'number' AND (e.value #>> '{}')::float8 = 0) AS zeros
    FROM "CandidateOutcome" co
    CROSS JOIN LATERAL jsonb_each(co."features"::jsonb) e
    WHERE co."anchorAt" >= ${since} AND co."anchorAt" < ${until}
    GROUP BY 1`;
  return {
    rows: Number(count?.rows ?? 0),
    fills: new Map(
      fills.map((f) => [
        f.feature,
        { feature: f.feature, present: Number(f.present), zeros: Number(f.zeros) },
      ]),
    ),
  };
}

export interface InputWatchDeps {
  read?: (since: Date, until: Date) => Promise<InputWindow>;
}

/**
 * Reads the fills once INPUT_WATCH_EVERY_MS has passed since the last read, and judges them;
 * between reads the dead inputs stay as last judged, so their notice is neither repeated nor
 * cleared. A failed read keeps the last state.
 */
export async function checkInputs(
  prev: InputWatchState | null,
  now: number,
  deps: InputWatchDeps = {},
): Promise<{ state: InputWatchState; problems: InputWatchProblem[] }> {
  const state = prev ?? { checkedAt: null, dead: {} };
  const last = state.checkedAt === null ? null : Date.parse(state.checkedAt);
  const problemsFor = (dead: Record<string, number>, texts: Record<string, string>) =>
    Object.keys(dead).map((feature) => ({
      key: `input:${feature}`,
      text: texts[feature] ?? `${feature} went dead (from ${dead[feature]}% of rows)`,
    }));
  if (last !== null && Number.isFinite(last) && now - last < INPUT_WATCH_EVERY_MS) {
    return { state, problems: problemsFor(state.dead, {}) };
  }
  const read = deps.read ?? readWindow;
  const recent = await read(new Date(now - INPUT_RECENT_MS), new Date(now));
  const refUntil = now - INPUT_REFERENCE_AGO_MS;
  const reference = await read(new Date(refUntil - INPUT_REFERENCE_MS), new Date(refUntil));
  const { dead, texts } = findDeadInputs(recent, reference, state.dead);
  return { state: { checkedAt: new Date(now).toISOString(), dead }, problems: problemsFor(dead, texts) };
}
