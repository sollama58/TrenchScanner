import type { ReactNode } from "react";

/**
 * Profit on the exit model (user asks 2026-12-09: Profit from the best trading models, then "Exit
 * model only, every alert"). Every alert is bought at its own alert time and sold by the exit model
 * that was serving when it fired (the worker's alertExitPricing.ts), 1% paid each way. Profit is the
 * average net return of the priced alerts. Display only: scores and ranking stay on the fixed exit
 * plan (owner decision 2026-12-09).
 */

/** The page the Profit figures link to. */
export const TRADING_MODELS_HREF = "#tradingmodels";

/** A record's exit-model figures, as the leaderboard sends them (absent on older builds). */
export interface ExitFields {
  avgExitReturnPct?: number | null;
  exitPriced?: number;
}

export interface ExitProfit {
  /** Average net return per priced alert, in percent; null with none priced. */
  value: number | null;
  priced: number;
}

export function exitProfit(r: ExitFields | null | undefined): ExitProfit {
  return { value: r?.avgExitReturnPct ?? null, priced: r?.exitPriced ?? 0 };
}

/** The figure's small print: how many alerts it stands on. */
export function exitProfitNote(p: ExitProfit): string {
  if (p.priced === 0) return "no alerts priced yet";
  return `${p.priced.toLocaleString()} alert${p.priced === 1 ? "" : "s"} priced`;
}

/** The hover text every Profit link carries. */
export const TRADING_MODELS_TITLE =
  "Profit per alert on the exit model: each alert bought when it fired and sold by the exit model, 1% paid each way. Open the Trading Models page.";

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
        {!compact && <span>Exit model</span>}
      </span>
      {compact && <span className="sr-only"> (on the exit model)</span>}
    </a>
  );
}
