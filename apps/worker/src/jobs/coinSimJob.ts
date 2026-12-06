import {
  BUYER_GROUPS,
  createLogger,
  fitCoinSim,
  prisma,
  SIM_MIN_ROWS,
  SIM_TRAITS_SQL,
  simInputsOf,
  simLabels,
  simPathOf,
  simTapeMixes,
  storeCoinSim,
  type SimTapeMix,
  type SimTrainingRow,
} from "@trenchscanner/core";
import type { JobRunMeta } from "../scheduler.js";
import { unpackPath } from "./pricePathRecorder.js";

const logger = createLogger("coin-sim");

/**
 * The coin simulator's admin preview (core's sim/coinSim.ts says what it is; owner pick
 * "Admin-only preview first", 2026-12-05; study: notes/coin-simulator-2026-12/README.md section
 * 3). Hourly on the trainer, after the wallet webs it reads (walletWebJob.ts): the graded decision
 * rows that have a complete stored tape, each coin's buyer mix at its decision off that tape read
 * against the newest web book, its traits off the row, its labels, and its 15-minute path off the
 * recorded price paths (PricePathRecord) where one covers it. Then fits the direct model, its
 * calibration and the look-alike library, and stores them in CoinSimModel for the #simulator page
 * (its own page since 2026-12-05, apps/api routes/coinSim.ts). No outside call; no alert or model
 * reads the result.
 *
 * Only "done" tapes train it. A tape ends "partial" when the coin was too busy after the call to
 * read back to its launch, and in the study partial tapes won 35.8% against 14.7% for complete
 * ones (tape status alone read AUC 0.63): training on them would teach the model the tape reader's
 * own limits. Their launch bags are also unknown.
 */
/** Days of decisions read: the wallet books' window (walletWebJob.ts WEB_WINDOW_DAYS). */
export const COIN_SIM_WINDOW_DAYS = 30;
/** Coins per mix read. */
const MIX_BATCH = 200;
/** Mints per price path read. */
const PATH_BATCH = 200;

interface DecisionRow {
  id: string;
  tokenId: string;
  mint: string;
  symbol: string | null;
  anchorAt: Date;
  labelValue: number;
  stoppedAt: Date | null;
  hit10x: boolean | null;
  traits: Record<string, unknown>;
}

export async function runCoinSimJob(opts: { now?: () => number } = {}): Promise<JobRunMeta> {
  const now = new Date((opts.now ?? Date.now)());
  const since = new Date(now.getTime() - COIN_SIM_WINDOW_DAYS * 86_400_000);
  const started = Date.now();

  // The decision each tape was read against, graded: one row per coin (a tape has one outcome).
  const decisions = await prisma.$queryRaw<DecisionRow[]>`
    SELECT o."id", o."tokenId", k."mintAddress" AS mint, k."symbol", o."anchorAt",
           o."labelValue", o."stoppedAt", o."hit10xIn1h" AS "hit10x", ${SIM_TRAITS_SQL} AS traits
    FROM "TokenTradeTape" t
    JOIN "CandidateOutcome" o ON o."id" = t."outcomeId"
    JOIN "Token" k ON k."id" = t."tokenId"
    WHERE t."status" = 'done' AND t."reason" IN ('called', 'sample')
      AND o."anchorAt" >= ${since} AND o."finalizedAt" IS NOT NULL AND o."labelValue" IS NOT NULL
    ORDER BY o."anchorAt"`;
  // Too few to fit is a quiet run, not a failure: the newest stored model (if any) stays.
  if (decisions.length < SIM_MIN_ROWS)
    return { skipped: "too few graded coins with a complete tape", coins: decisions.length };

  const mixes = new Map<string, SimTapeMix>();
  for (let i = 0; i < decisions.length; i += MIX_BATCH) {
    const batch = await simTapeMixes(decisions.slice(i, i + MIX_BATCH).map((d) => d.tokenId));
    for (const [k, v] of batch) mixes.set(k, v);
  }
  const readMs = Date.now() - started;

  // The 15-minute path after each decision, off the recorded price path that covers it.
  const paths = new Map<string, { path: number[]; peak: number }>();
  for (let i = 0; i < decisions.length; i += PATH_BATCH) {
    const batch = decisions.slice(i, i + PATH_BATCH);
    const records = await prisma.pricePathRecord.findMany({
      where: { mint: { in: batch.map((d) => d.mint) } },
      select: { mint: true, startAt: true, endAt: true, data: true },
    });
    for (const d of batch) {
      const covering = records.find(
        (r) => r.mint === d.mint && r.startAt <= d.anchorAt && r.endAt > d.anchorAt,
      );
      if (!covering) continue;
      try {
        const read = simPathOf(
          unpackPath(Buffer.from(covering.data)),
          covering.startAt,
          covering.endAt,
          d.anchorAt,
        );
        if (read) paths.set(d.id, read);
      } catch (err) {
        logger.warn("unreadable price path", { mint: d.mint, error: String(err) });
      }
    }
  }
  const pathMs = Date.now() - started - readMs;

  const rows: SimTrainingRow[] = [];
  for (const d of decisions) {
    const tape = mixes.get(d.tokenId);
    if (!tape) continue;
    const { win, stop, win4x, win10x } = simLabels(d);
    const p = paths.get(d.id);
    rows.push({
      tokenId: d.tokenId,
      mint: d.mint,
      symbol: d.symbol,
      anchorAt: d.anchorAt,
      inputs: simInputsOf(tape.mix, d.traits),
      win,
      stop,
      win4x,
      win10x,
      peak: p?.peak ?? null,
      path: p?.path ?? null,
      solIn: tape.solIn,
      solOut: tape.solOut,
      buyers: tape.buyers,
    });
  }
  if (rows.length < SIM_MIN_ROWS) return { skipped: "too few coins with a buyer mix", coins: rows.length };

  const fitStarted = Date.now();
  const { model, library } = await fitCoinSim(rows, now);
  const fitMs = Date.now() - fitStarted;
  const stored = await storeCoinSim(model, library);

  const meta: JobRunMeta = {
    modelId: stored.id,
    coins: rows.length,
    withPath: rows.filter((r) => r.path !== null).length,
    wins: rows.filter((r) => r.win).length,
    stops: rows.filter((r) => r.stop).length,
    groups: BUYER_GROUPS.length,
    aucWin: model.oof.aucWin === null ? null : Math.round(model.oof.aucWin * 1000) / 1000,
    aucStop: model.oof.aucStop === null ? null : Math.round(model.oof.aucStop * 1000) / 1000,
    top5Win: model.oof.top5Win === null ? null : Math.round(model.oof.top5Win * 1000) / 1000,
    libraryBytes: stored.bytes,
    removed: stored.removed,
    readMs,
    pathMs,
    fitMs,
    totalMs: Date.now() - started,
  };
  logger.info("coin simulator rebuilt", meta);
  return meta;
}
