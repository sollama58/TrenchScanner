import {
  prisma,
  createLogger,
  forEachWithConcurrency,
  buildCandidateFeatures,
  initialOutcomeAggregates,
  applyFillTick,
  applyPriceTick,
  computeFillLabels,
  computeOutcomeLabels,
  tenXVerdict,
  simulateExitPlan,
  applyTrailTick,
  foldWindowCloseTrail,
  exitPlanPositionOpen,
  cleanPeakPriceUsd,
  uncorroboratedPeak,
  EXIT_PLAN,
  CANDIDATE_WATCH_WINDOW_MINUTES,
  CANDIDATE_EXTENDED_WATCH_HOURS,
  WIN_WINDOW_MINUTES,
  TEN_X_WINDOW_MINUTES,
  decisionAnchor,
  dollarTicksFromCurve,
  dollarScaleBasis,
  fineTickWindow,
  nextCurveTapeCoveredMs,
  pumpCurveUsdPerUnit,
  FINE_TICK_LABEL_RULE,
  FINE_TICK_SMOOTHING_MS,
  FRESH_ANCHOR_LABEL_RULE,
  type Env,
  type DexScreenerClient,
  type ScoredToken,
  type FillAggregates,
  type OutcomeAggregates,
  SMOOTHED_FINE_TICK_LABEL_RULE,
} from "@trenchscanner/core";
import type { Prisma } from "@prisma/client";
import { curveLabelPrices } from "./curveTape.js";

const logger = createLogger("candidate-outcome");

/**
 * Cadence for rows past their 30-minute goal window that are still being watched to 24h (clean
 * winners and curated alerts - see CandidateOutcome.extended24h). Coarser than the goal window's
 * cadence on purpose: the run peak is a record of how far a winner went, not a label, and the
 * extended set is what would otherwise dominate the job's DexScreener volume.
 */
const EXTENDED_CHECK_INTERVAL_MINUTES = 5;

/** How many row updates are in flight at once after the (single, batched) price fetch. */
const UPDATE_CONCURRENCY = 10;

/**
 * How old a scan snapshot's price may be to stand in for a mint the sweep's own DexScreener fetch
 * didn't return. The scan prices every tracked token about once a minute from the same pairs, so
 * this covers one scan cycle with room for a slow one, and no more: an older price would be
 * stamped at its own time, which a later sweep has already looked past.
 */
const SNAPSHOT_FALLBACK_MAX_AGE_MS = 90_000;

/**
 * Rows come due this much before a full interval from the sweep's start. The scheduler starts the
 * next sweep one interval after this one started, give or take the few milliseconds its own
 * bookkeeping takes; without slack a row due at exactly that moment was a coin flip.
 */
const RESCHEDULE_SLACK_MS = 5_000;

/**
 * How long the sweep's DexScreener lookup may run. Under the one-minute cadence; what it has
 * not answered by then falls back to the scan's snapshots, and rows left with no price at all
 * are simply rescheduled, as they are after a failed fetch.
 */
const PRICE_FETCH_DEADLINE_MS = 40_000;

/**
 * How far back the two per-sweep repair passes look (by the alert's createdAt, which is
 * indexed). Each pass matches nothing in the steady state, but without a bound each one read
 * every curated alert ever written, every minute, and the table only grows (~800 a day). A copy
 * that is going to land does so within the row's 24h watch, so a week is generous; alerts older
 * than this that are still stranded were already looked at by every sweep of their first week.
 */
const REPAIR_LOOKBACK_MS = 7 * 86_400_000;

/**
 * A fetched price this far below the row's last price (or its scan price, before any) is checked
 * against the scan before it is folded in - see the suspect-tick note in runCandidateWatchJob.
 */
const CRASH_TICK_FRACTION = 0.1;
/**
 * How far behind the market DexScreener's prices run (45-60 s measured against Pump.fun's trades,
 * notes/audit-2026-10-12/timing.md). The low end: stamping a price too early would let it land
 * before the moment it really traded.
 */
export const DEXSCREENER_LAG_MS = 45_000;
/** A scan snapshot at least this share of the last price, taken since the previous sweep,
 *  contradicts a crash tick. */
const CRASH_CONTRADICTION_FRACTION = 0.3;
/**
 * Suspect crash ticks nothing confirmed or contradicted, by row, waiting one sweep for a second
 * reading - see the suspect-tick note in runCandidateWatchJob. In process: a restart only costs
 * such a tick one more sweep's wait.
 */
const pendingCrashTicks = new Map<string, { priceUsd: number; at: Date }>();
const MAX_PENDING_CRASH_TICKS = 10_000;

/**
 * Banks one training sample for the curated-alerts learner: this candidate, at this moment, with
 * these features - the watcher job then fills in what the price actually did. Called from the
 * scan cycle for every rug-screen-passing candidate; the spacing check is what turns "a token
 * sits in the band all day" into decorrelated hourly samples instead of sixty copies.
 *
 * Deliberately fired for every passing candidate rather than only curated/matched ones: a model
 * trained solely on tokens someone already selected can never learn anything outside that box,
 * and full-population labels are also what let the trainer evaluate ANY candidate gate offline.
 */
export interface CandidateSampleRef {
  id: string;
  /** False when the spacing window returned an existing row instead of creating one. */
  created: boolean;
}

/**
 * How a row was sampled - see CandidateOutcome.sampleKind. "emission" rows are always fresh
 * (they bypass spacing); "event", "entry", "hourly" and "match" rows each dedup against their own
 * kind, so an hourly sample never stops the token's looks-ready moment from being banked, or vice
 * versa, and the fast path's "entry" row never spends the cycle's event window.
 */
export type CandidateSampleKind = "hourly" | "event" | "second" | "entry" | "emission" | "match";

/** The decision moments: rows every seat decides on and stores its score on (seatScores). */
export const DECISION_SAMPLE_KINDS = [
  "event",
  "second",
  "entry",
] as const satisfies readonly CandidateSampleKind[];

/**
 * How long one "match" anchor is shared. Several users' filters catching the same token a minute
 * apart are graded from one anchor rather than one row each; much longer and a later match would
 * be graded from a price its user never saw.
 */
export const MATCH_SAMPLE_SPACING_MINUTES = 2;
/**
 * And only while the price is still about the anchor's: every call is graded from its own alert
 * price (label rule 3), and a token that moved 50% inside the spacing window would hand the
 * later alert a verdict ("2x", or a stop) its own price never earned.
 */
export const MATCH_ANCHOR_SHARE_TOLERANCE = 0.03;

export async function recordCandidateSample(
  tokenId: string,
  scored: ScoredToken,
  env: Env,
  opts: {
    /**
     * Skip the spacing dedup and always create a fresh row - used when a curated alert is being
     * emitted for a token whose last sample is stale: the alert's public outcome must be measured
     * from the alert's own moment, not from wherever the hourly sampler last happened to anchor.
     */
    bypassSpacing?: boolean;
    /** Create the row already on the 24h extended watch (curated alerts want the ultimate peak). */
    extended24h?: boolean;
    /** Defaults to "emission" with bypassSpacing, else "hourly". */
    kind?: CandidateSampleKind;
    /**
     * A caller's own transaction to write the row in (a curated alert anchors inside the locked
     * transaction that creates it, so a stand-down leaves no anchor behind). Not for "match"
     * rows, which take their own lock here.
     */
    db?: Prisma.TransactionClient;
  } = {},
): Promise<CandidateSampleRef | null> {
  // A label is "did the price multiply from the anchor" - a zero/absent anchor has no multiples.
  if (!Number.isFinite(scored.priceUsd) || scored.priceUsd <= 0) return null;
  // The fresh quote's price when the scan read one, else DexScreener's (see decisionAnchor).
  const anchor = decisionAnchor(scored);

  const kind: CandidateSampleKind = opts.kind ?? (opts.bypassSpacing ? "emission" : "hourly");

  const sample = async (db: Prisma.TransactionClient | typeof prisma): Promise<CandidateSampleRef> => {
    if (!opts.bypassSpacing) {
      const spacingMinutes =
        kind === "event" || kind === "second" || kind === "entry"
          ? env.CANDIDATE_EVENT_SPACING_MINUTES
          : kind === "match"
            ? MATCH_SAMPLE_SPACING_MINUTES
            : env.CANDIDATE_SAMPLE_SPACING_MINUTES;
      const spacingCutoff = new Date(Date.now() - spacingMinutes * 60_000);
      const recent = await db.candidateOutcome.findFirst({
        where: { tokenId, sampleKind: kind, anchorAt: { gt: spacingCutoff } },
        select: { id: true, anchorPriceUsd: true },
      });
      const sameAlertPrice =
        recent !== null &&
        (kind !== "match" ||
          Math.abs(recent.anchorPriceUsd - anchor.priceUsd) <=
            recent.anchorPriceUsd * MATCH_ANCHOR_SHARE_TOLERANCE);
      if (recent && sameAlertPrice) return { id: recent.id, created: false };
    }

    const anchorAt = new Date();
    const agg = initialOutcomeAggregates(anchor.priceUsd, anchorAt);
    const row = await db.candidateOutcome.create({
      data: {
        tokenId,
        anchorAt,
        anchorPriceUsd: anchor.priceUsd,
        anchorMcapUsd: anchor.marketCapUsd,
        sampleKind: kind,
        labelRule: anchor.labelRule,
        features: buildCandidateFeatures(scored) as Prisma.InputJsonValue,
        score: scored.score.total,
        // How long this process had been up: rows banked just after a restart start from empty
        // in-memory books, and this lets them be measured apart (CandidateOutcome.bootAgeSeconds).
        bootAgeSeconds: Math.floor(process.uptime()),
        nextCheckAt: new Date(anchorAt.getTime() + env.CANDIDATE_WATCH_INTERVAL_MINUTES * 60_000),
        extended24h: opts.extended24h ?? false,
        peak1hPriceUsd: agg.peak1hPriceUsd,
        low1hPriceUsd: agg.low1hPriceUsd,
        lowBefore2xPriceUsd: agg.lowBefore2xPriceUsd,
        peak24hPriceUsd: agg.peak24hPriceUsd,
        peakBeforeStopPriceUsd: agg.peakBeforeStopPriceUsd,
        peakBeforeStop60mPriceUsd: agg.peakBeforeStop60mPriceUsd,
      },
    });
    noteSampleBanked(kind, anchorAt.getTime());
    return { id: row.id, created: true };
  };

  // A "match" anchor is shared by every filter alert raised on the token inside the spacing
  // window, and two lanes raise them - the minutely scan and the 15-second fast pass (see
  // createMatchesForTargets) - each anchoring after its own locked match insert. Both would read
  // "no recent match row" and both would create one, so the spacing check and the create are
  // serialized under a per-token advisory lock; transaction-scoped, so it releases on commit or
  // rollback with no cleanup path. Event and second-look rows are written by the scan alone, but
  // during a deploy the old and new scanner run side by side, and both banked the same decision
  // 0-1.1 s apart (5 pairs in 7 days, audit 2026-10-14 L2 L1); they take the same lock, per kind.
  // Hourly rows need none: a twin there is one more sample an hour, not a doubled decision.
  const locked =
    kind === "match" || ((kind === "event" || kind === "second" || kind === "entry") && !opts.db);
  if (locked && !opts.bypassSpacing) {
    const lockKey = kind === "match" ? `match-anchor:${tokenId}` : `${kind}-anchor:${tokenId}`;
    return prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
        return sample(tx);
      },
      { maxWait: 10_000, timeout: 15_000 },
    );
  }
  return sample(opts.db ?? prisma);
}

/** Rows banked since the counters were last read, by kind - the scan cycle's data-continuity line. */
let bankedSinceRead: Record<string, number> = {};
let lastBankedAtMs: number | null = null;

function noteSampleBanked(kind: CandidateSampleKind, atMs: number): void {
  bankedSinceRead[kind] = (bankedSinceRead[kind] ?? 0) + 1;
  lastBankedAtMs = atMs;
}

/**
 * The training rows banked since the last read (hourly and event rows are what the models train
 * on), and when the newest of any kind was banked. Read by the scan cycle for its heartbeat and
 * its continuity alarm: a feed that stops banking samples stops learning, and nothing else in
 * the cycle's output says so.
 */
export function takeSampleStats(): { banked: Record<string, number>; lastBankedAt: Date | null } {
  const banked = bankedSinceRead;
  bankedSinceRead = {};
  return { banked, lastBankedAt: lastBankedAtMs === null ? null : new Date(lastBankedAtMs) };
}

/** Test hook. */
export function resetSampleStats(): void {
  bankedSinceRead = {};
  lastBankedAtMs = null;
}

/**
 * What the watcher reads of each due row: every column but `features`. The feature vector is
 * ~2KB of jsonb per row that the sweep never looks at, and it was being pulled for up to 2000
 * rows a minute. Every other scalar stays, so the row still passes as the OutcomeAggregates and
 * exit-plan inputs it is handed to (tsc checks that) - a column added later must be listed here
 * before the sweep can read it.
 */
const WATCH_ROW_SELECT = {
  id: true,
  tokenId: true,
  anchorAt: true,
  anchorPriceUsd: true,
  anchorMcapUsd: true,
  entryAt: true,
  signalPriceUsd: true,
  sampleKind: true,
  labelRule: true,
  score: true,
  nextCheckAt: true,
  lastCheckedAt: true,
  lastPriceUsd: true,
  lastDollarPriceUsd: true,
  lastDollarAt: true,
  curveTapeCoveredMs: true,
  extended24h: true,
  peak1hPriceUsd: true,
  peak1hAt: true,
  low1hPriceUsd: true,
  lowBefore2xPriceUsd: true,
  hit2xAt: true,
  peak24hPriceUsd: true,
  peak24hAt: true,
  peakBeforeStopPriceUsd: true,
  stoppedAt: true,
  peakBeforeStop60mPriceUsd: true,
  stopped60mAt: true,
  trailHighPriceUsd: true,
  trailExitAt: true,
  trailExitPriceUsd: true,
  fillPriceUsd: true,
  fillAt: true,
  fillSource: true,
  fillHit2xAt: true,
  fillStoppedAt: true,
  fillExitPriceUsd: true,
  finalizedAt: true,
  peak1hReturnPct: true,
  maxDrawdown1hPct: true,
  hit2xIn15m: true,
  hit2xIn1h: true,
  hit4xIn1h: true,
  hit10xIn1h: true,
  disqualified: true,
  labelValue: true,
  finalized24hAt: true,
  peak24hReturnPct: true,
  runPeakMinutes: true,
  simReturnPct: true,
  openReturnPct: true,
  token: { select: { mintAddress: true } },
  // So closing a window can push outcome copies onto the feed row - see runCandidateWatchJob.
  curatedAlerts: { select: { id: true } },
} satisfies Prisma.CandidateOutcomeSelect;

/**
 * The watcher: price-checks every open CandidateOutcome row that's due, folds the tick into the
 * row's running aggregates (see curation/labels.ts for the math), closes the 30-minute goal window
 * (the moment labels are written - the 2x-within-15-minutes verdict included), and retires
 * extended rows at 24h with their run peak: how high a winner went, and when.
 *
 * One batched DexScreener fetch per sweep covers every due row - the same 30-per-call endpoint
 * the scan itself uses - which is the whole reason this can run every minute. Tokens the fetch
 * doesn't return (dead pair, delisted) still get their nextCheckAt advanced so they can't
 * hot-loop the sweep, and a row the worker missed entirely (downtime) self-heals: the first
 * sweep after restart finalizes it from whatever was already observed - or, when nothing was
 * observed past the entry delay, retires it ungraded rather than inventing a loss.
 */
export async function runCandidateWatchJob(
  dexScreener: Pick<DexScreenerClient, "getTokensByAddresses"> & {
    /**
     * SOL/USD for scaling SOL-quoted curve prints (DexScreenerClient.solUsd). Absent on the
     * test double that scales a curve whose units already match the dollar print.
     */
    solUsd?: () => Promise<number | null>;
  },
  env: Env,
): Promise<Record<string, number> | void> {
  const startedAt = Date.now();
  // Rows are rescheduled from this moment (less RESCHEDULE_SLACK_MS), not from after the due-row
  // query. The scheduler starts the next sweep one interval after this one STARTED, so a row
  // rescheduled from after the query was a fraction of a second short of due when it came round,
  // and every row was checked every other minute - seven looks at the 15-minute win window
  // instead of fifteen, and a cohort whose price was missed once waited two minutes to retry.
  const sweepAt = new Date(startedAt);
  const due = await prisma.candidateOutcome.findMany({
    where: { finalized24hAt: null, nextCheckAt: { lte: sweepAt } },
    // Rows still inside their 30-minute window first (finalizedAt null), then the 24h-extended
    // ones: a late check inside the window can miss a 2x or a stop, while a winner's run peak only
    // gets recorded a little later. On 2026-10-05 the sweep hit its cap every minute (600 due),
    // and under nextCheckAt order alone the window rows queued behind the extended watch. Winners
    // whose 10x hour is still open (hit10xIn1h null) come next: a missed minute there can miss a
    // 10x the way a missed window minute misses a 2x.
    orderBy: [
      { finalizedAt: { sort: "asc", nulls: "first" } },
      { hit10xIn1h: { sort: "asc", nulls: "first" } },
      { nextCheckAt: "asc" },
    ],
    take: env.CANDIDATE_WATCH_MAX_BATCH,
    select: WATCH_ROW_SELECT,
  });
  if (due.length === 0) return;
  // At the cap, the rows the sweep left behind are the 24h-extended ones (sorted last), and a cap
  // hit every minute means they never get checked: the 600 cap was hit every minute for a day
  // before anyone noticed, so it is said out loud and on the heartbeat (atCap below).
  const atCap = due.length >= env.CANDIDATE_WATCH_MAX_BATCH;
  if (atCap) {
    logger.warn("candidate watch sweep at its cap - rows past it wait for the next sweep", {
      cap: env.CANDIDATE_WATCH_MAX_BATCH,
    });
  }

  const mints = [...new Set(due.map((row) => row.token.mintAddress))];
  // When the prices were seen. The batched fetch below can take a while (hundreds of mints, a
  // few at a time, with retries), and stamping each tick after it pushed prices seen just inside
  // a window out of it.
  const observedAt = new Date();
  const priceByMint = new Map<string, number>();
  // When each mint's own batch answered. The sweep is up to 2000 rows (~70 batches) and a
  // throttled DexScreener holds a batch for its Retry-After, so prices can arrive well into the
  // sweep; stamping them all at `observedAt` folded a 2x seen at minute 17 in as minute 15, and
  // a stop likewise. Bounded like the scan's own lookup, too: past the deadline the batches
  // already answered are used and the scan's snapshots stand in for the rest (below), instead of
  // one sweep running for minutes while the next one queues behind it.
  const seenAt = new Map<string, Date>();
  // The mints Jupiter priced (seconds old); the rest were priced by DexScreener - see restamp below.
  const freshSources = new Set<string>();
  // SOL/USD, once per sweep. A SOL-quoted curve's dollar price is its reserves times this, not
  // a lagged DexScreener print divided by the curve at a different instant (labels.ts). A miss
  // leaves the sweep on that ratio, which is what a test double with no solUsd does.
  let curveUsdPerUnit: number | null = null;
  if (typeof dexScreener.solUsd === "function") {
    try {
      const sol = await dexScreener.solUsd();
      curveUsdPerUnit = sol === null ? null : pumpCurveUsdPerUnit(sol);
    } catch (err) {
      logger.warn("SOL price for curve labels failed", { error: String(err) });
    }
  }
  try {
    for (const candidate of await dexScreener.getTokensByAddresses(mints, undefined, {
      timeoutMs: 8_000,
      retries: 1,
      deadlineMs: PRICE_FETCH_DEADLINE_MS,
      seenAt,
      freshSources,
      // Its own reading, not the one the scan just took: the crash-tick guard below checks a
      // fetched price against the scan's snapshot, which proves nothing if they are one quote.
      fresh: true,
    })) {
      // A pair with no price string comes back as 0, which is "no price", not a price: it must
      // fall through to the snapshot path below (not block it), and it must never become the
      // row's lastPriceUsd, which the crash-tick guard reads as its reference.
      if (Number.isFinite(candidate.priceUsd) && candidate.priceUsd > 0) {
        priceByMint.set(candidate.mintAddress, candidate.priceUsd);
      }
    }
  } catch (err) {
    // Still fall through to the per-row loop: advancing nextCheckAt (with no price) is what
    // keeps a DexScreener outage from freezing the due set into one ever-growing sweep.
    logger.warn("price fetch failed, advancing checks without prices", { error: String(err) });
  }
  const fromDex = priceByMint.size;

  // Two cases read the scan's own latest snapshots (same DexScreener pairs, priced about once a
  // minute), each only from a snapshot taken since the row's previous check, so a tick never lands
  // behind one the row has already seen:
  //
  // - Mints the fetch didn't return. A 30-mint batch that times out or is refused drops every
  //   mint in it, and because rows banked in the same scan sort together, the same cohort kept
  //   landing in the failing batch sweep after sweep: on 2026-10-05 up to 17% of an hour's rows
  //   got no price through the whole 15-minute win window and closed ungraded, while the scan was
  //   pricing those tokens every minute. The snapshot stands in, stamped at its own time.
  // - Suspect crash ticks. Around a pump.fun graduation DexScreener can briefly answer with a
  //   price ~50x below the token's (a fresh pool's, on the evidence), and that one tick stopped the
  //   row out: about 1% of decision rows on 2026-10-04/05, including some that went on to double.
  //   A fetched price under CRASH_TICK_FRACTION of the row's last price is skipped for this sweep
  //   when a newer snapshot still shows the token well above it. A real rug has no such snapshot
  //   (the scan sees the crash too), so it lands, at most one sweep later.
  const referencePrice = (row: (typeof due)[number]) => row.lastPriceUsd ?? row.anchorPriceUsd;
  const isSuspect = (row: (typeof due)[number]) => {
    const price = priceByMint.get(row.token.mintAddress);
    return price !== undefined && price < referencePrice(row) * CRASH_TICK_FRACTION;
  };
  const snapshotByMint = new Map<string, { priceUsd: number; at: Date }>();
  const snapshotTokenIds = [
    ...new Set(
      due
        .filter((row) => !priceByMint.has(row.token.mintAddress) || isSuspect(row))
        .map((row) => row.tokenId),
    ),
  ];
  if (snapshotTokenIds.length > 0) {
    try {
      const snapshots = await prisma.$queryRaw<{ mintAddress: string; priceUsd: number; takenAt: Date }[]>`
        SELECT DISTINCT ON (s."tokenId") t."mintAddress", s."priceUsd", s."takenAt"
        FROM "TokenSnapshot" s
        JOIN "Token" t ON t."id" = s."tokenId"
        WHERE s."tokenId" = ANY(${snapshotTokenIds})
          AND s."takenAt" >= ${new Date(observedAt.getTime() - SNAPSHOT_FALLBACK_MAX_AGE_MS)}
        ORDER BY s."tokenId", s."takenAt" DESC`;
      for (const snap of snapshots) {
        if (Number.isFinite(snap.priceUsd) && snap.priceUsd > 0) {
          snapshotByMint.set(snap.mintAddress, { priceUsd: snap.priceUsd, at: snap.takenAt });
        }
      }
    } catch (err) {
      logger.warn("snapshot price lookup failed", { error: String(err) });
    }
  }

  let finalized = 0;
  let retired = 0;
  let unobserved = 0;
  let uncorroborated = 0;
  let fromSnapshots = 0;
  let crashTicksSkipped = 0;
  let crashTicksDeferred = 0;
  let fineTicks = 0;
  await forEachWithConcurrency(due, UPDATE_CONCURRENCY, async (row) => {
    try {
      const tickAt = observedAt;
      const fetched = priceByMint.get(row.token.mintAddress);
      const latest = snapshotByMint.get(row.token.mintAddress);
      // Newer than both the last check and the anchor: an alert moves a row's anchor to send time
      // after it may have been checked, and a snapshot from before the alert must not fill it.
      const seenUpTo = Math.max(row.lastCheckedAt?.getTime() ?? 0, row.anchorAt.getTime());
      const newer = latest && latest.at.getTime() > seenUpTo ? latest : undefined;
      const reference = referencePrice(row);
      const crashLike = (p: number) => p < reference * CRASH_TICK_FRACTION;
      // The tick this sweep would fold in: the fetched price, else the scan's newer snapshot.
      let candidate: { priceUsd: number; at: Date; fromSnapshot: boolean } | undefined =
        fetched !== undefined
          ? { priceUsd: fetched, at: seenAt.get(row.token.mintAddress) ?? tickAt, fromSnapshot: false }
          : newer && { ...newer, fromSnapshot: true };
      // A row anchored on a fresh quote (rule 4) is graded on when each price really traded: a
      // DexScreener price - fetched, or the scan's snapshot of one - is about DEXSCREENER_LAG_MS
      // behind the market, so it is stamped that much earlier, and one that then lands at or
      // before the anchor is a price from before the decision and not a tick at all. Rule-3 rows
      // are anchored on DexScreener's own lagged price and keep reading its prices as they were.
      const restamp = (c: typeof candidate): typeof candidate => {
        if (!c || row.labelRule < FRESH_ANCHOR_LABEL_RULE) return c;
        if (!c.fromSnapshot && freshSources.has(row.token.mintAddress)) return c;
        const at = new Date(c.at.getTime() - DEXSCREENER_LAG_MS);
        return at > row.anchorAt ? { ...c, at } : undefined;
      };
      candidate = restamp(candidate);
      // Suspect crash ticks (see above). A fetched one the scan's newer snapshot contradicts is
      // skipped, and that snapshot stands in as this sweep's tick. One nothing confirms or
      // contradicts - a snapshot standing in for a missed fetch, or a fetch on a token the scan
      // no longer snapshots (above the band) - waits one sweep and lands only if the next sweep
      // still sees it, at the time it was first seen. One the scan confirms lands at once.
      const ticks: { priceUsd: number; at: Date }[] = [];
      const pending = pendingCrashTicks.get(row.id);
      pendingCrashTicks.delete(row.id);
      const closing =
        row.finalizedAt === null &&
        tickAt.getTime() - row.anchorAt.getTime() >= CANDIDATE_WATCH_WINDOW_MINUTES * 60_000;
      // A sweep with no price at all says nothing either way: the held tick keeps waiting.
      if (!candidate && pending) pendingCrashTicks.set(row.id, pending);
      if (candidate && crashLike(candidate.priceUsd)) {
        const confirmedByScan =
          !candidate.fromSnapshot &&
          newer !== undefined &&
          newer.priceUsd < reference * CRASH_CONTRADICTION_FRACTION;
        if (!candidate.fromSnapshot && newer !== undefined && !confirmedByScan) {
          crashTicksSkipped += 1;
          candidate = restamp({ ...newer, fromSnapshot: true });
        } else if (!confirmedByScan && !pending && !closing) {
          crashTicksDeferred += 1;
          pendingCrashTicks.set(row.id, { priceUsd: candidate.priceUsd, at: candidate.at });
          candidate = undefined;
        } else if (pending && pending.at < candidate.at) {
          ticks.push(pending);
        }
      }
      if (candidate) ticks.push({ priceUsd: candidate.priceUsd, at: candidate.at });
      if (candidate?.fromSnapshot) fromSnapshots += 1;
      // Sub-minute curve prints the minute fetch cannot see. A SOL quote is scaled by SOL/USD.
      // Otherwise the scale is a real dollar print (this sweep's, or the last one stored on the
      // row), never lastPriceUsd after a curve tick has been written there. Prints are clamped
      // to the label window: past it, only the minute sample moves the 24h peak.
      const dollar = dollarScaleBasis({
        candidate: candidate ? { at: candidate.at, priceUsd: candidate.priceUsd } : null,
        lastDollarAt: row.lastDollarAt,
        lastDollarPriceUsd: row.lastDollarPriceUsd,
        labelRule: row.labelRule,
        lastPriceUsd: row.lastPriceUsd,
        lastCheckedAt: row.lastCheckedAt,
      });
      const slice = fineTickWindow(
        row.anchorAt,
        seenUpTo,
        Math.max(tickAt.getTime(), dollar?.at.getTime() ?? tickAt.getTime()),
      );
      let usedFineTicks = false;
      // Which of this sweep's ticks are curve-tape prints: the fill target marks its fill by source.
      const tapeTicks = new Set<{ priceUsd: number; at: Date }>();
      let coveredAdd = 0;
      if (slice) {
        const prices = curveLabelPrices(row.token.mintAddress, slice.afterMs, slice.untilMs);
        coveredAdd = prices.coveredMs;
        // The same prints with the smoothing window's history before the slice (rule 6).
        const history = curveLabelPrices(
          row.token.mintAddress,
          slice.afterMs - FINE_TICK_SMOOTHING_MS,
          slice.untilMs,
        );
        const scaleAt =
          dollar ??
          (curveUsdPerUnit !== null && prices.quoteIsSol
            ? { at: new Date(slice.afterMs), priceUsd: 1 }
            : null);
        if (scaleAt) {
          // Only a SOL quote uses the SOL/USD scale. A coin-quoted curve stays on the dollar
          // print's own ratio: that scale is not lamports per raw token.
          const fine = dollarTicksFromCurve(
            history,
            scaleAt,
            prices.quoteIsSol ? (curveUsdPerUnit ?? undefined) : undefined,
            { afterMs: slice.afterMs, untilMs: slice.untilMs },
          );
          if (fine.length > 0) {
            usedFineTicks = true;
            fineTicks += fine.length;
            ticks.push(...fine);
            for (const t of fine) tapeTicks.add(t);
            ticks.sort((a, b) => a.at.getTime() - b.at.getTime());
          }
        }
      }
      const last = ticks.at(-1);
      const price = last?.priceUsd;
      // When the price was seen: its batch's answer, or the snapshot's own time - a 2x or a stop is
      // timed by when the price existed, not by when this sweep got round to it.
      const priceAt = last?.at ?? tickAt;

      // The Prisma row structurally IS an OutcomeAggregates - same field names on purpose.
      const merged: OutcomeAggregates & FillAggregates = { ...row };
      const aggUpdates: Partial<OutcomeAggregates> = {};
      for (const t of ticks) {
        const u = applyPriceTick(merged, t.priceUsd, t.at);
        Object.assign(merged, u);
        Object.assign(aggUpdates, u);
      }
      // The fill target (curation/fillTarget.ts), folded from the same ticks while the window is
      // open and written beside the labels. It reads nothing the labels write and they read
      // nothing of it. An unobserved row (entryAt null) is closed ungraded below, fill and all.
      const fillUpdates: ReturnType<typeof applyFillTick> = {};
      if (row.finalizedAt === null) {
        for (const t of ticks) {
          const u = applyFillTick(merged, t.priceUsd, t.at, tapeTicks.has(t));
          Object.assign(merged, u);
          Object.assign(fillUpdates, u);
        }
      }
      // The exit plan's trailing exit: armed by the plan's first sale (a tick at the first rung
      // before the stop) inside the window, then moved by every tick until it fires or the hold
      // cap. A window-close price at or above 2x does not arm the trail while the window peak is
      // higher; foldWindowCloseTrail applies that peak first, then the close. A trail the hold
      // cap already closed stops moving: a row kept on the 24h watch past the cap would otherwise
      // go on raising its high and could book an exit hours after the return it no longer describes.
      const trailUpdates: ReturnType<typeof applyTrailTick> = {};
      if (row.finalizedAt === null || (row.trailHighPriceUsd != null && row.simReturnPct === null)) {
        // The window peak, after this sweep's in-window ticks. A close at or above 2x must not
        // arm the trail at itself while that peak is higher: the 4x and 10x rungs would drop,
        // and a close already through the peak's trail would stay open. The close is folded
        // after the peak (foldWindowCloseTrail).
        const windowPeak = cleanPeakPriceUsd(merged);
        for (const t of ticks) {
          const closeTick =
            closing && price !== undefined && t.priceUsd === price && t.at.getTime() === priceAt.getTime();
          if (closeTick && merged.trailHighPriceUsd == null && windowPeak > t.priceUsd) continue;
          const u = applyTrailTick(merged, t.priceUsd, t.at);
          Object.assign(merged, u);
          Object.assign(trailUpdates, u);
        }
      }

      // lastCheckedAt is the bar a later snapshot has to clear ("newer" above), so it records the
      // moment of the price this row just folded in, never an earlier one.
      const data: Prisma.CandidateOutcomeUpdateInput = {
        ...aggUpdates,
        ...trailUpdates,
        ...fillUpdates,
        lastCheckedAt: priceAt > tickAt ? priceAt : tickAt,
        // Null stays null until a sweep actually had tape inside the window.
        ...(coveredAdd > 0 || row.curveTapeCoveredMs != null
          ? { curveTapeCoveredMs: nextCurveTapeCoveredMs(row.curveTapeCoveredMs, coveredAdd) }
          : {}),
      };
      if (price !== undefined) data.lastPriceUsd = price;
      // The scale basis is the dollar print, even when lastPriceUsd is a later curve tick.
      if (candidate) {
        data.lastDollarPriceUsd = candidate.priceUsd;
        data.lastDollarAt = candidate.at;
      }
      // Rule 6 is rule 4's anchor plus these prints, smoothed. A rule-3 row keeps rule 3: its anchor
      // is the scan price, and a higher rule would start restamping DexScreener's lag. History on
      // rule 4 is not rewritten; only a row that actually folded a curve print moves. A row stamped
      // 5 before smoothing shipped keeps 5: some of its prints were folded in raw.
      if (usedFineTicks && row.labelRule >= FRESH_ANCHOR_LABEL_RULE && row.labelRule < FINE_TICK_LABEL_RULE) {
        data.labelRule = SMOOTHED_FINE_TICK_LABEL_RULE;
      }

      const elapsedMs = tickAt.getTime() - row.anchorAt.getTime();
      const labelWindowMs = CANDIDATE_WATCH_WINDOW_MINUTES * 60_000;
      const winWindowMs = WIN_WINDOW_MINUTES * 60_000;
      const extendedWindowMs = CANDIDATE_EXTENDED_WATCH_HOURS * 3_600_000;
      const tenXWindowMs = TEN_X_WINDOW_MINUTES * 60_000;
      // Never NaN: Postgres would store it, and a NaN run peak poisons the model score's sort.
      const peak24hReturnPct = () => {
        const pct = ((merged.peak24hPriceUsd - merged.anchorPriceUsd) / merged.anchorPriceUsd) * 100;
        return Number.isFinite(pct) ? pct : null;
      };
      const runPeakMinutesOf = () =>
        merged.peak24hAt ? (merged.peak24hAt.getTime() - merged.anchorAt.getTime()) / 60_000 : null;

      let extended = row.extended24h;
      let closedLabels: ReturnType<typeof computeOutcomeLabels> | null = null;
      let fillLabels: ReturnType<typeof computeFillLabels> = null;
      let simReturnPct: number | null = null;
      let finalPeak24hPct: number | null = null;
      let runPeakMinutes: number | null = null;
      let closedUngraded = false;
      // The plan's return landing after the window: the trailing share fired or reached its cap.
      let simSettled = false;
      // The 10x tier's verdict, when this tick settles it - at the 30-minute close for anything it
      // already decides, else on the first tick past the hour (the row is a clean winner on the
      // extended watch by then). Null while it is still open.
      let tenX: boolean | null = null;
      if (row.finalizedAt === null && elapsedMs > winWindowMs && merged.entryAt === null) {
        // The win window closed without a single price: the worker was down, or DexScreener had
        // nothing for the mint through it. A first price past the win window is refused
        // (applyPriceTick), so there is nothing to grade from and
        // the row is retired ungraded now rather than price-checked for another 15 minutes -
        // finalizedAt stays null, which keeps it out of training, the AI's graded record and every
        // hit rate, and no verdict is copied to an alert. Graded, it read as a clean loss off the
        // scan price with nothing observed, and every alert of an outage became a public loss.
        data.finalized24hAt = tickAt;
        closedUngraded = true;
        unobserved += 1;
      } else if (
        row.finalizedAt === null &&
        elapsedMs >= labelWindowMs &&
        uncorroboratedPeak(row.labelRule, merged)
      ) {
        // A rule-3 row whose window peak reached UNCORROBORATED_PEAK_MAX_MULTIPLE of its anchor:
        // nothing but the scan's own price stands behind that anchor, and every such peak seen so
        // far was a bad anchor, not a run (labels.ts). Retired ungraded like an unobserved row, so
        // it stays out of training, every hit rate and every return, and an alert on it is stamped
        // closed with no verdict. The aggregates are kept as the evidence.
        data.finalized24hAt = tickAt;
        closedUngraded = true;
        uncorroborated += 1;
      } else if (row.finalizedAt === null && elapsedMs >= labelWindowMs) {
        closedLabels = computeOutcomeLabels(merged);
        data.finalizedAt = tickAt;
        data.peak1hReturnPct = closedLabels.peak1hReturnPct;
        data.maxDrawdown1hPct = closedLabels.maxDrawdown1hPct;
        data.hit2xIn15m = closedLabels.hit2xIn15m;
        data.hit2xIn1h = closedLabels.hit2xIn1h;
        data.hit4xIn1h = closedLabels.hit4xIn1h;
        data.disqualified = closedLabels.disqualified;
        if (closedLabels.hit10xIn1h !== null) {
          tenX = closedLabels.hit10xIn1h;
          data.hit10xIn1h = tenX;
        }
        data.labelValue = closedLabels.labelValue;
        // Null when no price was seen after the fill delay: no trade to grade, the columns stay null.
        fillLabels = computeFillLabels(merged);
        if (fillLabels) {
          data.fillWin = fillLabels.fillWin;
          data.fillReturnPct = fillLabels.fillReturnPct;
        }
        // The call's return under the fixed exit plan. A call that never sold closes at this
        // tick's price (the first seen at or after the window closed) or, without one, the last
        // price the row saw. The window peak arms an unarmed trail before that close can: a
        // close already at or above 2x must not become the high, or the 4x and 10x rungs drop
        // and a close through the peak's trail stays open. A close through the armed high fills
        // at the price seen. A close still above the level leaves the share open.
        const closePrice = price ?? row.lastPriceUsd;
        const trailClose = foldWindowCloseTrail(merged, closePrice, priceAt);
        Object.assign(merged, trailClose);
        Object.assign(data, trailClose);
        simReturnPct = simulateExitPlan(merged, closePrice);
        data.simReturnPct = simReturnPct;
        finalized += 1;

        // Clean winners graduate to the 24h watch so the record shows how far they ultimately
        // ran, and when they peaked - the run peak the stats, the dashboard and the training
        // report's runner traits read. A disqualified 2x doesn't - it already trains as a loss,
        // and its later path teaches nothing a dud's would.
        if (closedLabels.hit2xIn1h && !closedLabels.disqualified && !extended) {
          extended = true;
          data.extended24h = true;
        }
      }

      // A call whose trailing share was still held at the close: out at the trail's level the
      // tick it fired, else at this tick's price once the plan's hold cap has passed. Its return
      // and, for a row not on the 24h watch, its retirement wait for that.
      if (row.finalizedAt !== null && row.simReturnPct === null && exitPlanPositionOpen(row)) {
        const capPassed = elapsedMs >= EXIT_PLAN.trailMaxHoldMinutes * 60_000;
        const capPrice = capPassed ? (price ?? row.lastPriceUsd) : null;
        const settled = simulateExitPlan(merged, null, EXIT_PLAN, capPrice);
        if (settled !== null) {
          simReturnPct = settled;
          data.simReturnPct = settled;
          simSettled = true;
        }
      }
      const positionOpen = exitPlanPositionOpen({
        ...merged,
        simReturnPct: simReturnPct ?? row.simReturnPct,
      });
      // While the trailing share is held, what the call would return if it sold now: the share
      // priced at the latest reading, as the hold cap would price it. Reports average it in,
      // labelled open, so a winner riding its trail isn't missing while the losers are counted.
      const openReturnPct =
        positionOpen && !closedUngraded
          ? simulateExitPlan(merged, null, EXIT_PLAN, price ?? row.lastPriceUsd)
          : null;
      if (openReturnPct !== row.openReturnPct) data.openReturnPct = openReturnPct;
      // A row not on the 24h watch retires the moment its labels and its return are both in: at
      // the window close for a call that stopped or never sold, at the trail's exit for one that
      // sold. (A row closed ungraded retired above.)
      if (
        !extended &&
        !positionOpen &&
        data.finalized24hAt === undefined &&
        (closedLabels !== null || row.finalizedAt !== null)
      ) {
        finalPeak24hPct = peak24hReturnPct();
        runPeakMinutes = runPeakMinutesOf();
        data.finalized24hAt = tickAt;
        data.peak24hReturnPct = finalPeak24hPct;
        data.runPeakMinutes = runPeakMinutes;
        retired += 1;
      }

      // A clean winner whose hour was still open at the 30-minute close: settled the moment it
      // reaches 10x or falls to the stop, else on the first tick past the hour. Rows that don't
      // track the tier (null peak) never get a verdict.
      if (row.finalizedAt !== null && row.hit10xIn1h === null && merged.peakBeforeStop60mPriceUsd != null) {
        tenX = tenXVerdict(
          merged,
          row.hit2xIn1h === true && row.disqualified === false,
          elapsedMs >= tenXWindowMs,
        );
        if (tenX !== null) data.hit10xIn1h = tenX;
      }

      if (extended && data.finalized24hAt === undefined && elapsedMs >= extendedWindowMs) {
        finalPeak24hPct = peak24hReturnPct();
        runPeakMinutes = runPeakMinutesOf();
        data.finalized24hAt = tickAt;
        data.peak24hReturnPct = finalPeak24hPct;
        data.runPeakMinutes = runPeakMinutes;
        retired += 1;
      }

      if (data.finalized24hAt === undefined) {
        // Every minute through the label window, and on through the hour while the 10x is still
        // open - the tier is graded at the same cadence as the 2x and 4x.
        const tenXOpen =
          merged.peakBeforeStop60mPriceUsd != null &&
          (data.hit10xIn1h ?? row.hit10xIn1h) === null &&
          elapsedMs < tenXWindowMs;
        const stepMinutes =
          elapsedMs < labelWindowMs || tenXOpen
            ? env.CANDIDATE_WATCH_INTERVAL_MINUTES
            : EXTENDED_CHECK_INTERVAL_MINUTES;
        data.nextCheckAt = new Date(sweepAt.getTime() + stepMinutes * 60_000 - RESCHEDULE_SLACK_MS);
      }

      // A closing window is also the feed's moment of truth: copy the verdict onto any curated
      // alert anchored to this row. Copies (not just the live relation) because the training row
      // itself is pruned on CANDIDATE_OUTCOME_RETENTION_DAYS while the feed's track record isn't.
      //
      // Both writes go in ONE transaction. Split, a crash or a transient error between them left
      // the outcome finalized and the alert's verdict columns null forever - and once the
      // training row was pruned there was nothing left to recompute them from, so the card
      // degraded to "unknown" and dropped out of the hit-rate counters permanently. Match rows
      // got exactly this repair (repairOutcomeBookkeeping); curated alerts never did, so the
      // one ledger the product describes as permanent was the one with no safety net.
      const copyVerdict =
        row.curatedAlerts.length > 0 &&
        (closedLabels !== null || finalPeak24hPct !== null || tenX !== null || simSettled);
      // User-filter alerts anchored here get the same verdict, under the same all-or-nothing
      // rule. Found through the token (Match.tokenId is indexed; candidateOutcomeId deliberately
      // isn't - see schema.prisma).
      const copyToMatches = row.sampleKind === "match" && (closedLabels !== null || tenX !== null);
      // An alert whose row closed with no price seen gets only the closing time: that is what tells the
      // feed and the hit-rate report "this one will never be graded" - without it the card kept
      // reading as a live miss off the unmoved anchor, and the report counted it as pending
      // forever. Copied, like the verdicts, because the row itself is pruned later.
      const stampUngraded = row.curatedAlerts.length > 0 && closedUngraded;

      const copyRunPeak = row.sampleKind === "match" && finalPeak24hPct !== null;
      // Only if the row is still anchored where this sweep read it, and no other sweep has ticked
      // it since. A curated alert no longer moves that anchor to send time (emitCuratedAlert);
      // the compare still drops a tick that raced another write of the same row. And candidate-watch runs with no
      // job lock, so for the minute a deploy runs two scanners both sweep: every tick writes
      // lastCheckedAt, so the second one's claim on the value it read misses, and its peaks and
      // labels, computed from the same stale read, stay unwritten. The next sweep picks both up.
      const rowUpdate = {
        where: { id: row.id, anchorAt: row.anchorAt, lastCheckedAt: row.lastCheckedAt },
        data: data as Prisma.CandidateOutcomeUpdateManyMutationInput,
      };
      // A plain mid-window tick is one UPDATE; only a closing or retiring row, whose copies have
      // to land with it or not at all, opens a transaction. Every one of up to 2000 rows a minute
      // used to hold a pooled connection open for an interactive transaction, ten at a time, on
      // the pool the scan and the fast lane share.
      if (!copyVerdict && !stampUngraded && !copyToMatches && !copyRunPeak) {
        await prisma.candidateOutcome.updateMany(rowUpdate);
        return;
      }
      await prisma.$transaction(async (tx) => {
        const written = await tx.candidateOutcome.updateMany(rowUpdate);
        if (written.count === 0) return;
        if (copyVerdict) {
          await tx.curatedAlert.updateMany({
            where: { candidateOutcomeId: row.id },
            data: {
              ...(closedLabels !== null
                ? {
                    peak1hReturnPct: closedLabels.peak1hReturnPct,
                    maxDrawdown1hPct: closedLabels.maxDrawdown1hPct,
                    hit2xIn15m: closedLabels.hit2xIn15m,
                    hit2xIn1h: closedLabels.hit2xIn1h,
                    hit4xIn1h: closedLabels.hit4xIn1h,
                    disqualified: closedLabels.disqualified,
                    simReturnPct,
                    ...(fillLabels
                      ? {
                          fillPriceUsd: merged.fillPriceUsd,
                          fillSource: merged.fillSource,
                          fillWin: fillLabels.fillWin,
                          fillReturnPct: fillLabels.fillReturnPct,
                        }
                      : {}),
                  }
                : {}),
              ...(simSettled ? { simReturnPct } : {}),
              ...(tenX !== null ? { hit10xIn1h: tenX } : {}),
              ...(finalPeak24hPct !== null
                ? { peak24hReturnPct: finalPeak24hPct, runPeakMinutes, outcomeFinalizedAt: tickAt }
                : {}),
            },
          });
        }
        if (stampUngraded) {
          await tx.curatedAlert.updateMany({
            where: { candidateOutcomeId: row.id, outcomeFinalizedAt: null },
            data: { outcomeFinalizedAt: tickAt },
          });
        }
        if (copyToMatches) {
          await tx.match.updateMany({
            where: { tokenId: row.tokenId, candidateOutcomeId: row.id },
            data: {
              ...(closedLabels !== null
                ? {
                    peak1hReturnPct: closedLabels.peak1hReturnPct,
                    maxDrawdown1hPct: closedLabels.maxDrawdown1hPct,
                    hit2xIn1h: closedLabels.hit2xIn1h,
                    hit4xIn1h: closedLabels.hit4xIn1h,
                    disqualified: closedLabels.disqualified,
                    ...(fillLabels
                      ? { fillWin: fillLabels.fillWin, fillReturnPct: fillLabels.fillReturnPct }
                      : {}),
                  }
                : {}),
              ...(tenX !== null ? { hit10xIn1h: tenX } : {}),
            },
          });
        }
        // The run peak too, once the row retires: the filter leaderboard's run-size part reads it
        // from the alert, so it survives the anchor being pruned.
        if (copyRunPeak) {
          await tx.match.updateMany({
            where: { tokenId: row.tokenId, candidateOutcomeId: row.id },
            data: { peak24hReturnPct: finalPeak24hPct },
          });
        }
      });
    } catch (err) {
      logger.error("failed to update candidate outcome", { id: row.id, error: String(err) });
    }
  });
  // Oldest first: a row that retired or left the sweep holding one never claims it.
  for (const id of pendingCrashTicks.keys()) {
    if (pendingCrashTicks.size <= MAX_PENDING_CRASH_TICKS) break;
    pendingCrashTicks.delete(id);
  }

  const repaired =
    (await repairCuratedVerdicts()) + (await repairUngradedAlerts()) + (await repairSettledReturns());

  // Returned as well as logged: it lands on the job's heartbeat, so GET /health/worker shows how
  // many due rows the fetch priced and how many closed with no price seen - the regression above was
  // invisible there before.
  const summary = {
    due: due.length,
    atCap: atCap ? 1 : 0,
    mints: mints.length,
    pricesFound: fromDex,
    fromSnapshots,
    crashTicksSkipped,
    crashTicksDeferred,
    fineTicks,
    finalized,
    retired,
    retiredUngraded: unobserved,
    uncorroboratedPeaks: uncorroborated,
    repaired,
  };
  logger.info("candidate watch sweep complete", { durationMs: Date.now() - startedAt, ...summary });
  return summary;
}

/**
 * Copies a return that settled after the window (the trailing exit, or the hold cap) onto curated
 * alerts that still read null for it. The copy lands in the settling transaction, so in the steady
 * state this matches nothing; it is the same safety net the verdict copies have, for the one copy
 * that lands later than the rest.
 */
async function repairSettledReturns(): Promise<number> {
  try {
    return await prisma.$executeRaw`
      UPDATE "CuratedAlert" a
      SET "simReturnPct" = o."simReturnPct"
      FROM "CandidateOutcome" o
      WHERE o."id" = a."candidateOutcomeId"
        AND a."createdAt" >= ${new Date(Date.now() - REPAIR_LOOKBACK_MS)}
        AND a."simReturnPct" IS NULL
        AND a."hit2xIn1h" IS NOT NULL
        AND o."simReturnPct" IS NOT NULL`;
  } catch (err) {
    logger.warn("failed to copy settled returns", { error: String(err) });
    return 0;
  }
}

/**
 * Stamps the closing time onto curated alerts whose row was retired ungraded (no price inside the
 * win window) before the watcher copied it - rows closed by earlier builds, which stamped nothing,
 * so their alerts read as pending or as a live miss. One statement; it matches nothing once the
 * stranded alerts are stamped, and only alerts whose row still exists can be found.
 */
async function repairUngradedAlerts(): Promise<number> {
  try {
    return await prisma.$executeRaw`
      UPDATE "CuratedAlert" a
      SET "outcomeFinalizedAt" = o."finalized24hAt"
      FROM "CandidateOutcome" o
      WHERE o."id" = a."candidateOutcomeId"
        AND a."createdAt" >= ${new Date(Date.now() - REPAIR_LOOKBACK_MS)}
        AND a."outcomeFinalizedAt" IS NULL
        AND a."hit2xIn1h" IS NULL
        AND o."finalized24hAt" IS NOT NULL
        AND o."finalizedAt" IS NULL`;
  } catch (err) {
    logger.warn("failed to stamp ungraded alerts", { error: String(err) });
    return 0;
  }
}

/**
 * Backfills verdict columns onto curated alerts whose outcome row is finalized (or whose 10x tier
 * has settled) but whose copies never landed.
 *
 * The copy is written in the same transaction as the finalization now, so nothing new should
 * arrive here - but rows stranded by the old split-write path are still out there, and a repair
 * that only exists for future bugs is not much of a repair. Cheap: the filter matches nothing in
 * the steady state, and the work is bounded by whatever it does find.
 *
 * Only alerts whose training row still exists can be repaired. Once that row is pruned the
 * numbers are genuinely gone, which is exactly why the copy has to be atomic in the first place.
 */
async function repairCuratedVerdicts(): Promise<number> {
  const stranded = await prisma.curatedAlert.findMany({
    where: {
      createdAt: { gte: new Date(Date.now() - REPAIR_LOOKBACK_MS) },
      OR: [
        { hit2xIn15m: null, candidateOutcome: { is: { finalizedAt: { not: null } } } },
        // The 10x tier settles after the other verdicts, in its own write; one whose copy was
        // lost is repaired the same way.
        { hit10xIn1h: null, candidateOutcome: { is: { hit10xIn1h: { not: null } } } },
      ],
    },
    select: {
      id: true,
      candidateOutcome: {
        select: {
          peak1hReturnPct: true,
          maxDrawdown1hPct: true,
          hit2xIn15m: true,
          hit2xIn1h: true,
          hit4xIn1h: true,
          hit10xIn1h: true,
          disqualified: true,
          simReturnPct: true,
          fillPriceUsd: true,
          fillSource: true,
          fillWin: true,
          fillReturnPct: true,
          peak24hReturnPct: true,
          runPeakMinutes: true,
          finalized24hAt: true,
        },
      },
    },
    take: 200,
  });
  if (stranded.length === 0) return 0;

  let repaired = 0;
  for (const alert of stranded) {
    const outcome = alert.candidateOutcome;
    if (!outcome) continue;
    try {
      await prisma.curatedAlert.update({
        where: { id: alert.id },
        data: {
          peak1hReturnPct: outcome.peak1hReturnPct,
          maxDrawdown1hPct: outcome.maxDrawdown1hPct,
          hit2xIn15m: outcome.hit2xIn15m,
          hit2xIn1h: outcome.hit2xIn1h,
          hit4xIn1h: outcome.hit4xIn1h,
          hit10xIn1h: outcome.hit10xIn1h,
          disqualified: outcome.disqualified,
          simReturnPct: outcome.simReturnPct,
          fillPriceUsd: outcome.fillPriceUsd,
          fillSource: outcome.fillSource,
          fillWin: outcome.fillWin,
          fillReturnPct: outcome.fillReturnPct,
          ...(outcome.peak24hReturnPct !== null
            ? { peak24hReturnPct: outcome.peak24hReturnPct, runPeakMinutes: outcome.runPeakMinutes }
            : {}),
          ...(outcome.finalized24hAt !== null ? { outcomeFinalizedAt: outcome.finalized24hAt } : {}),
        },
      });
      repaired += 1;
    } catch (err) {
      logger.warn("failed to repair curated verdict", { id: alert.id, error: String(err) });
    }
  }
  return repaired;
}
