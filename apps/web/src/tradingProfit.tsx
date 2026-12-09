import type { ReactNode } from "react";

/**
 * Profit on the trading models (user ask 2026-12-09: switch the "Profit" stat "to instead use the
 * best Entry and Exit models, with hotlinks … to the Entry/Exit Models page"). Every alert is priced
 * on the entry timer and exit model that were serving when it fired (the worker's
 * alertStackPricing.ts): the timer decides whether and when to buy, the exit model when to sell,
 * 1% paid each way. Profit is the average net return a trade of the alerts the timer bought.
 * Display only: scores and ranking stay on the fixed exit plan (owner decision 2026-12-09).
 */

/** The page the Profit figures link to. */
export const TRADING_MODELS_HREF = "#tradingmodels";

/** A record's stack figures, as the leaderboard and the feed's mix send them (absent on older builds). */
export interface StackFields {
  avgStackReturnPct?: number | null;
  stackPriced?: number;
  stackBought?: number;
}

export interface StackProfit {
  /** Average net return a trade, in percent; null when none of its alerts was bought yet. */
  value: number | null;
  /** Alerts the entry timer bought, of the ones priced. */
  bought: number;
  priced: number;
}

export function stackProfit(r: StackFields | null | undefined): StackProfit {
  return {
    value: r?.avgStackReturnPct ?? null,
    bought: r?.stackBought ?? 0,
    priced: r?.stackPriced ?? 0,
  };
}

/** The figure's small print: how many alerts it stands on. */
export function stackProfitNote(p: StackProfit): string {
  if (p.priced === 0) return "no alerts priced yet";
  if (p.bought === 0) return `none of ${p.priced.toLocaleString()} alerts bought`;
  return `${p.bought.toLocaleString()} of ${p.priced.toLocaleString()} alerts traded`;
}

/** The hover text every Profit link carries. */
export const TRADING_MODELS_TITLE =
  "Profit a trade on the trading models: the entry model picks when to buy, the exit model when to sell, 1% paid each way. Open the Trading Models page.";

/** The chip's mark: a rising line out to an arrow (a trade, bought then sold). */
export function TradingModelsGlyph() {
  return (
    <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden>
      <path d="M2 12 L6 7 L9 9.5 L14 3" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M10.5 3 H14 V6.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

/**
 * A Profit label that links to the Trading Models page: the label, then a small chip naming the
 * models behind the figure. `compact` drops the chip's words for tight spots (a card's foot).
 */
export function TradingModelsLink({
  children,
  compact = false,
}: {
  children?: ReactNode;
  compact?: boolean;
}) {
  return (
    <a className="trm-link" href={TRADING_MODELS_HREF} title={TRADING_MODELS_TITLE}>
      {children}
      <span className={`trm-chip${compact ? " compact" : ""}`} aria-hidden={compact || undefined}>
        <TradingModelsGlyph />
        {!compact && <span>Entry + Exit</span>}
      </span>
      {compact && <span className="sr-only"> (on the trading models)</span>}
    </a>
  );
}
