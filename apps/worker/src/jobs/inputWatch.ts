import { prisma, CANDIDATE_FEATURE_NAMES, TRADE_FLOW_FEATURES } from "@trenchscanner/core";

/**
 * Every recorded model input against its own normal fill (logging review 2026-11-29). The training
 * run's fill-rate alarm (runGuard.ts) watches only the inputs the learners read, within its own
 * window, and /stats/features lists two dozen inputs that are dead by design beside any that just
 * broke - so holderGrowthPct, holderGrowth10mPct and pathHolderSlope10m went dead with nothing
 * saying so until the daily check-in read the list by hand. Here each input's last few hours are
 * compared with the same inputs a week earlier: an input that is always dead is dead in both and
 * is never told, one that broke is told within the hour.
 *
 * Each kind of row is judged apart (INPUT_POPULATIONS, program review 2026-12-03). The first
 * version read every row as one population, and an input's fill differs by the kind of row:
 * holderGrowthPct is on about 65% of hourly rows and 10% of decision rows. It was told dead in the
 * RugCheck gap of 11-29 against a reference from the Helius outage of 11-22, when nearly every row
 * banked was an hourly one (78.9%). RugCheck came back on 11-30 and the input with it, to its usual
 * 35-42% of all rows - under the 55% it needed to recover - so the notice stood for good and
 * pipeline-watch had no clean run from then on. Within one kind of row the mix cannot move the fill.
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

/**
 * Fills the owner moved on purpose: an input in one is not judged while the reference window (a
 * week back) still starts before the change, and a notice it had is dropped, so the watch judges
 * it again only against a week that ran under the new fill. Without this a planned drop reads as a
 * break and, since the fill it "died" from never comes back, stands until the reference passes.
 *
 * - transferredSupplyPct and transferWalletCount, 2026-12-18 (#1548, owner decision at the Helius
 *   audit's 48-hour check): the contender reads of 12-16 (#1519) were capped at
 *   HOLDER_TRANSFER_CONTENDER_READS_PER_HOUR (800). Their fill on decision rows went from 50-80% on
 *   12-16..18 to 12-19% after (3-7% before 12-16); the cap spends its 15-20k credits a day as set.
 *   The watch told them dead against 29.5% from 12-23 on.
 */
export const INPUT_FILL_CHANGES: readonly { features: readonly string[]; at: Date }[] = [
  { features: ["transferredSupplyPct", "transferWalletCount"], at: new Date("2026-12-18T02:00:00Z") },
];

/** The inputs whose fill INPUT_FILL_CHANGES moved after `referenceFrom` (the reference window's start). */
export function fillChangedSince(
  referenceFrom: number,
  changes: readonly { features: readonly string[]; at: Date }[] = INPUT_FILL_CHANGES,
): Set<string> {
  return new Set(changes.filter((c) => c.at.getTime() > referenceFrom).flatMap((c) => c.features));
}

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

/**
 * The kinds of row judged apart: the decision rows (event, entry, second and emission rows, too few
 * each to judge alone), the hourly sample and the filter-match rows.
 */
export const INPUT_POPULATIONS = ["decision", "hourly", "match"] as const;
export type InputPopulation = (typeof INPUT_POPULATIONS)[number];
/** One window per kind of row; a kind with no rows in the span may be absent. */
export type InputWindows = Readonly<Partial<Record<InputPopulation, InputWindow>>>;

const EMPTY_WINDOW: InputWindow = { rows: 0, fills: new Map() };

export interface InputWatchState {
  checkedAt: string | null;
  /**
   * The inputs told dead, as "input@population", with their reference fill (percent) when they
   * died. A key with no population is from before the kinds were judged apart: dropped at the next
   * read and judged afresh (see checkInputs).
   */
  dead: Record<string, number>;
}

/** "holderGrowthPct@hourly" to its input and population; null for a key that carries no population. */
function splitDeadKey(key: string): { feature: string; population: InputPopulation } | null {
  const at = key.lastIndexOf("@");
  if (at <= 0) return null;
  const population = key.slice(at + 1);
  if (!(INPUT_POPULATIONS as readonly string[]).includes(population)) return null;
  return { feature: key.slice(0, at), population: population as InputPopulation };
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
 * after the break, and must not clear it - or to INPUT_RECOVER_RATIO of a reference that is not
 * itself dead against that fill (at least INPUT_DROP_RATIO of it).
 *
 * The second way back (2026-12-13): the fill an input dies from is its reference day's, and a
 * reference day can run well above the input's usual fill. curveRet3mPct on hourly rows died at
 * 24.7% of them (2026-12-05's day) in the Helius outage of 12-12, and its usual 12-14% never
 * reached the 17.3% it needed, so the notice stood for good after the scan came back. A healthy
 * reference says what normal is; a reference from after a break is dead against the fill it died
 * from, and clears nothing.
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
      const refNow = pct(reference.fills.get(feature)?.present ?? 0, reference.rows);
      const backOnReference =
        reference.rows >= INPUT_MIN_ROWS &&
        refNow > 0 &&
        refNow >= was * INPUT_DROP_RATIO &&
        nowPct >= refNow * INPUT_RECOVER_RATIO;
      if ((nowPct < was * INPUT_RECOVER_RATIO && !backOnReference) || allZero) {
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

/** The state as the heartbeat stores it: no arrays, so the dead inputs go as "name@population:pct,...". */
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

/** Fills of every input on the rows banked in [since, until), per kind of row (INPUT_POPULATIONS). */
async function readWindows(since: Date, until: Date): Promise<InputWindows> {
  const counts = await prisma.$queryRaw<{ population: string; rows: bigint }[]>`
    SELECT CASE "sampleKind" WHEN 'hourly' THEN 'hourly' WHEN 'match' THEN 'match' ELSE 'decision' END AS population,
           count(*) AS rows
    FROM "CandidateOutcome"
    WHERE "anchorAt" >= ${since} AND "anchorAt" < ${until}
    GROUP BY 1`;
  const fills = await prisma.$queryRaw<
    { population: string; feature: string; present: bigint; zeros: bigint }[]
  >`
    SELECT CASE co."sampleKind" WHEN 'hourly' THEN 'hourly' WHEN 'match' THEN 'match' ELSE 'decision' END AS population,
           e.key AS feature,
           count(*) FILTER (WHERE jsonb_typeof(e.value) = 'number') AS present,
           count(*) FILTER (WHERE jsonb_typeof(e.value) = 'number' AND (e.value #>> '{}')::float8 = 0) AS zeros
    FROM "CandidateOutcome" co
    CROSS JOIN LATERAL jsonb_each(co."features"::jsonb) e
    WHERE co."anchorAt" >= ${since} AND co."anchorAt" < ${until}
    GROUP BY 1, 2`;
  const out: Partial<Record<InputPopulation, InputWindow>> = {};
  for (const population of INPUT_POPULATIONS) {
    out[population] = {
      rows: Number(counts.find((c) => c.population === population)?.rows ?? 0),
      fills: new Map(
        fills
          .filter((f) => f.population === population)
          .map((f) => [
            f.feature,
            { feature: f.feature, present: Number(f.present), zeros: Number(f.zeros) },
          ]),
      ),
    };
  }
  return out;
}

export interface InputWatchDeps {
  read?: (since: Date, until: Date) => Promise<InputWindows>;
}

/**
 * Reads the fills once INPUT_WATCH_EVERY_MS has passed since the last read, and judges them, each
 * kind of row against the same kind a week before; between reads the dead inputs stay as last
 * judged, so their notice is neither repeated nor cleared. A failed read keeps the last state.
 */
export async function checkInputs(
  prev: InputWatchState | null,
  now: number,
  deps: InputWatchDeps = {},
): Promise<{ state: InputWatchState; problems: InputWatchProblem[] }> {
  const state = prev ?? { checkedAt: null, dead: {} };
  const last = state.checkedAt === null ? null : Date.parse(state.checkedAt);
  const problemsFor = (dead: Record<string, number>, texts: Record<string, string>) =>
    Object.keys(dead).map((key) => {
      const split = splitDeadKey(key);
      return {
        key: `input:${key}`,
        text:
          texts[key] ??
          (split
            ? `${split.feature} went dead on ${split.population} rows (from ${dead[key]}% of them)`
            : `${key} went dead (from ${dead[key]}% of rows)`),
      };
    });
  if (last !== null && Number.isFinite(last) && now - last < INPUT_WATCH_EVERY_MS) {
    return { state, problems: problemsFor(state.dead, {}) };
  }
  const read = deps.read ?? readWindows;
  const recent = await read(new Date(now - INPUT_RECENT_MS), new Date(now));
  const refUntil = now - INPUT_REFERENCE_AGO_MS;
  const reference = await read(new Date(refUntil - INPUT_REFERENCE_MS), new Date(refUntil));
  const dead: Record<string, number> = {};
  const texts: Record<string, string> = {};
  const changed = fillChangedSince(refUntil - INPUT_REFERENCE_MS);
  const features = CANDIDATE_FEATURE_NAMES.filter((f) => !changed.has(f));
  for (const population of INPUT_POPULATIONS) {
    // What this kind of row had dead. A key with no population was judged on every row at once
    // and is not carried over: its reference fill is not a fill of any one kind.
    const previous: Record<string, number> = {};
    for (const [key, was] of Object.entries(state.dead)) {
      const split = splitDeadKey(key);
      if (split?.population === population && !changed.has(split.feature)) previous[split.feature] = was;
    }
    const judged = findDeadInputs(
      recent[population] ?? EMPTY_WINDOW,
      reference[population] ?? EMPTY_WINDOW,
      previous,
      features,
    );
    for (const [feature, was] of Object.entries(judged.dead)) {
      const key = `${feature}@${population}`;
      dead[key] = was;
      const text = judged.texts[feature];
      if (text !== undefined) texts[key] = `${text} (${population} rows)`;
    }
  }
  return { state: { checkedAt: new Date(now).toISOString(), dead }, problems: problemsFor(dead, texts) };
}
