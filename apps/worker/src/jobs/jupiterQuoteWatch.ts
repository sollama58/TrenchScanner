import { createLogger, recordDataOutage, type FreshQuote } from "@trenchscanner/core";
import { curvePriceOf } from "./curveTape.js";

const logger = createLogger("jupiter-quote-watch");

/**
 * Jupiter's fresh quotes, checked as the scan reads them (2026-12-14, notes/perf-jump-2026-12-14).
 * From 2026-12-13 17:30 to 12-14 07:00 UTC Jupiter's token search kept answering with quotes
 * stamped seconds old, but without holder counts (jupHolderCount null on 92-98% of decisions,
 * 0-2% on other days), and its prices sat a median 20-30% off the fills taken half a second later.
 * Those prices anchored the decisions, so labels counted 2x's no buyer got, and nothing noticed:
 * Helius kept billing, so the "no-billed-calls" reading saw no gap.
 *
 * A read whose quotes mostly lack holder counts is a degraded answer. A run of them lasting
 * DEGRADED_MIN_RUN_MS is recorded as a "jupiter-degraded" data outage (core's dataOutages.ts), so
 * training, the live scales, probation and the champion leave that stretch out as they leave a
 * Helius gap. Nothing here changes an input; a quote far off its coin's curve is moved to the
 * curve by readFreshQuotes (scanJob.ts), counted here as curveAnchored.
 *
 * It also counts how far each quote sits from the coin's own bonding curve (the curve tape, exact
 * on chain), read through the batch's median scale, so a stretch of off prices shows on the scan's
 * heartbeat (`jupiterQuotes`) before anyone acts on it.
 */

/** Fewer quotes than this in a read say nothing about Jupiter as a whole. */
export const DEGRADED_MIN_QUOTES = 5;
/** The share of a read's quotes without a holder count that makes it degraded. */
export const DEGRADED_SHARE = 0.5;
/** How long a run of degraded reads lasts before it is recorded: a blip is not an outage. */
export const DEGRADED_MIN_RUN_MS = 10 * 60_000;
/** A quote further than this from the batch's curve scale counts as off the curve. */
export const OFF_CURVE_RATIO = 1.25;
/** Fewer curve-priced quotes than this in a read give no scale to measure against. */
const MIN_CURVE_PRICED = 3;

/** Whether a read's quotes are mostly missing holder counts; null when too few to say. */
export function quotesDegraded(quotes: readonly Pick<FreshQuote, "holderCount">[]): boolean | null {
  if (quotes.length < DEGRADED_MIN_QUOTES) return null;
  const missing = quotes.filter((q) => q.holderCount === undefined || q.holderCount === null).length;
  return missing / quotes.length >= DEGRADED_SHARE;
}

/**
 * How many quotes sit further than OFF_CURVE_RATIO from the coin's curve price, measured on the
 * read's median dollars-per-curve-unit (one SOL price for every Pump.fun curve, so the median is
 * the scale and needs no SOL quote). Null without MIN_CURVE_PRICED curve-priced quotes.
 */
export function offCurveCount(pairs: readonly { quoteUsd: number; curve: number }[]): {
  priced: number;
  off: number;
} | null {
  const usable = pairs.filter((p) => p.quoteUsd > 0 && p.curve > 0);
  if (usable.length < MIN_CURVE_PRICED) return null;
  const scales = usable.map((p) => p.quoteUsd / p.curve).sort((a, b) => a - b);
  const scale = scales[scales.length >> 1]!;
  const off = usable.filter((p) => {
    const ratio = p.quoteUsd / (p.curve * scale);
    return ratio > OFF_CURVE_RATIO || ratio < 1 / OFF_CURVE_RATIO;
  }).length;
  return { priced: usable.length, off };
}

export interface JupiterQuoteStats {
  reads: number;
  degradedReads: number;
  quotes: number;
  withoutHolders: number;
  curvePriced: number;
  offCurve: number;
  /** Quotes priced at their coin's curve instead (readFreshQuotes, curveAnchoredQuote). */
  curveAnchored: number;
}

const emptyStats = (): JupiterQuoteStats => ({
  reads: 0,
  degradedReads: 0,
  quotes: 0,
  withoutHolders: 0,
  curvePriced: 0,
  offCurve: 0,
  curveAnchored: 0,
});

export class JupiterQuoteWatch {
  /** When the current run of degraded reads began (ms epoch); null while Jupiter answers whole. */
  private runFrom: number | null = null;
  private stats = emptyStats();

  constructor(
    private readonly record: (span: { startedAt: Date; endedAt: Date }) => Promise<void> = (span) =>
      recordDataOutage("jupiter-degraded", span),
    private readonly curvePrice: (mint: string, now: number) => number | null = curvePriceOf,
  ) {}

  /**
   * One read's quotes. Returns the outage span written for this read, if any. Never rejects: a
   * failed write is logged and the next degraded read writes the span again.
   */
  async note(
    quotes: ReadonlyMap<string, FreshQuote>,
    now = Date.now(),
  ): Promise<{ startedAt: Date; endedAt: Date } | null> {
    const list = [...quotes.values()];
    this.stats.reads += 1;
    this.stats.quotes += list.length;
    this.stats.withoutHolders += list.filter(
      (q) => q.holderCount === undefined || q.holderCount === null,
    ).length;
    const curve = offCurveCount(
      [...quotes].flatMap(([mint, q]) => {
        const c = this.curvePrice(mint, now);
        return c === null ? [] : [{ quoteUsd: q.priceUsd, curve: c }];
      }),
    );
    if (curve) {
      this.stats.curvePriced += curve.priced;
      this.stats.offCurve += curve.off;
    }
    const degraded = quotesDegraded(list);
    if (degraded === null) return null;
    if (!degraded) {
      if (this.runFrom !== null) {
        logger.info("Jupiter quotes whole again", { minutes: Math.round((now - this.runFrom) / 60_000) });
      }
      this.runFrom = null;
      return null;
    }
    this.stats.degradedReads += 1;
    if (this.runFrom === null) {
      this.runFrom = now;
      logger.warn("Jupiter quotes without holder counts", { quotes: list.length });
    }
    if (now - this.runFrom < DEGRADED_MIN_RUN_MS) return null;
    const span = { startedAt: new Date(this.runFrom), endedAt: new Date(now) };
    try {
      await this.record(span);
    } catch (err) {
      logger.warn("Jupiter outage not recorded", { error: String(err) });
    }
    return span;
  }

  /** Quotes a read moved to their coin's curve price (readFreshQuotes). */
  noteCurveAnchored(count: number): void {
    this.stats.curveAnchored += count;
  }

  /** Counts since the last call, for the scan's heartbeat. */
  takeStats(): JupiterQuoteStats {
    const out = this.stats;
    this.stats = emptyStats();
    return out;
  }
}

/** The scan's watch (readFreshQuotes). */
export const jupiterQuoteWatch = new JupiterQuoteWatch();
