import { prisma } from "./db.js";
import { createLogger } from "./logger.js";

const logger = createLogger("helius-governor");

/**
 * The Helius governor (user decision 2026-12-12, "Pay overage, governor as backstop"). The account
 * pays for credits past the plan, so running past 10M is no longer an outage; what it guards
 * against is a spike that would run the cycle past what the owner is willing to spend
 * (HELIUS_CYCLE_CEILING_CREDITS). Before it, the only response was the hard stand-down once Helius
 * refused calls (apiUsage.ts), which stopped the whole scanner (12-12 04:30 to 15:00 UTC, the third
 * time that month) when shedding a quarter of the reads would have kept it going.
 *
 * pipeline-watch works out the level about once an hour from the cycle's credits and the last
 * day's rate (worker's heliusBudget.ts) and publishes it through one SystemHeartbeat row; every
 * process reads that row with the stand-down's and refuses, at the fetch meter, the calls of the
 * features its level sheds. Decision reads are never shed:
 *  - level 1: display reads (chart chain fill, wallet names, live curves and trades for viewers,
 *    New Pairs), about 17k credits a day in 12-05 to 12-11.
 *  - level 2: also training reads (the trade tape's Helius lanes and the wallet backfill), about
 *    another 175k a day.
 * Websocket streams are not shed here: they open per feature and bill by bytes, not per call.
 */

export type HeliusShedLevel = 0 | 1 | 2;
export type HeliusFeatureTier = "display" | "training" | "keep";

/**
 * Features by the first segment their ApiUsage feature carries (a job's name, the API's own loop,
 * or the API route for a request's reads), as the panel listed them 12-05 to 12-11. Anything not
 * listed is "keep": a feature added later is never shed by accident.
 */
const DISPLAY_FEATURES = new Set([
  "candle-chain-fill",
  "wallet-names",
  "live-curves",
  "live-trades",
  "newpairs",
  "newpairs-holders",
  "own-overhang",
]);
const DISPLAY_API_ROUTES = [/^api \/wallets\/names(\/|$)/];
const TRAINING_FEATURES = new Set(["trade-tape"]);
/** Nested stages of a keep job that are training: the scan's backfill of old wallets' history. */
const TRAINING_STAGES = new Set(["scan/walletBackfill"]);

/** Pure: which tier `feature` (an ApiUsage feature name) belongs to. */
export function heliusFeatureTier(feature: string): HeliusFeatureTier {
  if (TRAINING_STAGES.has(feature)) return "training";
  const first = feature.split("/")[0] ?? feature;
  if (TRAINING_FEATURES.has(first)) return "training";
  if (DISPLAY_FEATURES.has(first)) return "display";
  if (DISPLAY_API_ROUTES.some((r) => r.test(feature))) return "display";
  return "keep";
}

/** Pure: whether `level` sheds `feature`'s Helius calls. */
export function shedsHeliusFeature(level: HeliusShedLevel, feature: string): boolean {
  if (level === 0) return false;
  const tier = heliusFeatureTier(feature);
  if (tier === "display") return true;
  return tier === "training" && level >= 2;
}

/** Spent this share of the ceiling, training goes too, whatever the rate. */
export const SHED_TRAINING_AT_SPENT = 0.9;
/** Projected past this multiple of the ceiling, training goes too. */
export const SHED_TRAINING_AT_PROJECTED = 1.25;
/** A level steps down only once the projection is this far under the line that raised it. */
export const SHED_STEP_DOWN_MARGIN = 0.9;

/**
 * Pure: the level for the cycle so far. `projectedCycle` is the cycle's credits if the last day's
 * rate holds to its end (heliusBudget.ts projectPlan). Null ceiling: no governor, level 0.
 */
export function nextHeliusShedLevel(
  prev: HeliusShedLevel,
  input: { ceiling: number | null | undefined; cycleCredits: number; projectedCycle: number },
): HeliusShedLevel {
  const { ceiling, cycleCredits, projectedCycle } = input;
  if (!ceiling || ceiling <= 0) return 0;
  const raise = (line: number, at: HeliusShedLevel) =>
    projectedCycle >= line || (prev >= at && projectedCycle >= line * SHED_STEP_DOWN_MARGIN);
  if (cycleCredits >= SHED_TRAINING_AT_SPENT * ceiling) return 2;
  if (raise(SHED_TRAINING_AT_PROJECTED * ceiling, 2)) return 2;
  if (raise(ceiling, 1)) return 1;
  return 0;
}

/** The SystemHeartbeat row the level is shared through. Not a job: listings leave it out. */
export const HELIUS_GOVERNOR_ROW = "helius-governor";
/**
 * A published level lapses this long after it was set: pipeline-watch writes it about once an
 * hour, and a level that nobody renews (pipeline-watch down) should not shed reads for days.
 */
export const HELIUS_SHED_TTL_MS = 3 * 60 * 60_000;

const governor = { level: 0 as HeliusShedLevel, setAt: 0, shed: 0 };

/** The level this process sheds at, at `now` (0 once the last level has lapsed). */
export function heliusShedLevel(now = Date.now()): HeliusShedLevel {
  return now - governor.setAt < HELIUS_SHED_TTL_MS ? governor.level : 0;
}

/** Whether this process sheds `feature`'s Helius calls now. */
export function heliusShedsFeature(feature: string, now = Date.now()): boolean {
  return shedsHeliusFeature(heliusShedLevel(now), feature);
}

/** Counts a call the governor refused (apiUsage.ts's meteredFetch). */
export function countHeliusShed(): void {
  governor.shed += 1;
}

/** This process's level, when it was set, and the calls refused since start. */
export function heliusGovernorStatus(now = Date.now()): {
  level: HeliusShedLevel;
  setAt: string | null;
  shedCalls: number;
} {
  return {
    level: heliusShedLevel(now),
    setAt: governor.setAt ? new Date(governor.setAt).toISOString() : null,
    shedCalls: governor.shed,
  };
}

function adopt(level: HeliusShedLevel, setAt: number): void {
  const before = heliusShedLevel();
  governor.level = level;
  governor.setAt = setAt;
  const after = heliusShedLevel();
  if (after !== before) logger.warn("Helius shed level changed", { from: before, to: after });
}

function readLevel(v: unknown): HeliusShedLevel {
  return v === 1 || v === 2 ? v : 0;
}

/** Sets the level here and in every process sharing the row (pipeline-watch). Whether it was written. */
export async function publishHeliusShedLevel(level: HeliusShedLevel, now = Date.now()): Promise<boolean> {
  adopt(level, now);
  try {
    await prisma.systemHeartbeat.upsert({
      where: { job: HELIUS_GOVERNOR_ROW },
      create: { job: HELIUS_GOVERNOR_ROW, lastRunAt: new Date(now), meta: { level, setAt: now } },
      update: { lastRunAt: new Date(now), meta: { level, setAt: now } },
    });
    return true;
  } catch (err) {
    logger.warn("Helius shed level not written", { error: String(err) });
    return false;
  }
}

/** Takes on the shared level when it is newer than this process's. The meter runs it with the stand-down's sync. */
export async function syncHeliusShedLevel(): Promise<void> {
  const row = await prisma.systemHeartbeat.findUnique({
    where: { job: HELIUS_GOVERNOR_ROW },
    select: { meta: true },
  });
  const m = row?.meta as Record<string, unknown> | null | undefined;
  if (!m || typeof m.setAt !== "number") return;
  if (m.setAt > governor.setAt) adopt(readLevel(m.level), m.setAt);
}

/** Tests: forgets the level and the count. */
export function resetHeliusGovernor(): void {
  governor.level = 0;
  governor.setAt = 0;
  governor.shed = 0;
}
