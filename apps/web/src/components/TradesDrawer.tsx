/*
 * The trade cards and figures the Portfolio tab shows. They were also the Trades pullout's until
 * that pullout came off the page (user ask 2026-12-08): Portfolio has the same trades.
 */
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { Card } from "../api";
import { ago, change, pct, shortAddress, signedPct, solUsdAgeText, usd } from "../format";
import { openTokenModal } from "../tokenModal";
import { TokenImage } from "./TokenImage";
import { BrainIcon } from "./Icons";

export interface TradeCoin {
  mint: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  entryAt: string;
  lastTradeAt: string;
  buys: number;
  sells: number;
  spentSol: number;
  gotSol: number;
  held: number;
  closed: boolean;
  entryMcapUsd: number | null;
  pnlSol: number | null;
  pnlPct: number | null;
  /**
   * When the open coin's price was known current (ISO) and where it came from; absent from older
   * API builds. "stored" is the last scan's or viewer's price, which can be old.
   */
  priceAt?: string | null;
  priceSource?: "curve" | "market" | "stored" | null;
  /** What the chain says the wallet holds (whole coins), when read; absent from older API builds. */
  chainHeld?: number | null;
  /** The wallet's balance still disagrees with the trades read: no PnL can be told. */
  mismatch?: boolean;
  calledBefore: { at: string; modelName: string | null; confidence: number } | null;
  card: Card | null;
  scan: "scanning" | "scanned" | "none";
}

export interface TradeStats {
  hours: number;
  trades: number;
  buys: number;
  sells: number;
  coins: number;
  volumeSol: number;
  closed: number;
  open: number;
  winRatePct: number | null;
  realizedSol: number;
  unrealizedSol: number | null;
  bestMultiple: number | null;
  medianHoldMinutes: number | null;
  calledFirst: number;
  entries: number;
}

/** An open coin's price this old (or a stored one) is named on its card. */
export const TRADE_PRICE_STALE_MS = 2 * 60_000;

/**
 * The line an open coin's card adds under its result: why it has no PnL, or how old its price is.
 * Null for a sold-out coin, and for one priced live just now.
 */
export function tradeCardNote(coin: TradeCoin, now: number): string | null {
  if (coin.mismatch)
    return coin.chainHeld === 0
      ? "Your wallet no longer holds it, and the sale couldn't be read"
      : "Your wallet's balance doesn't match the trades read";
  if (coin.closed || coin.priceSource === undefined) return null;
  if (coin.priceSource === null) return coin.pnlSol === null ? "No price yet" : null;
  if (!coin.priceAt) return "Price time unknown";
  const old = now - Date.parse(coin.priceAt) >= TRADE_PRICE_STALE_MS;
  if (!old && coin.priceSource !== "stored") return null;
  return `Price as of ${ago(coin.priceAt, now)}`;
}

/** "Updated just now / 3m ago" for an answer's readAt, with a failed refresh named. */
export function updatedText(readAt: string | undefined, failed: boolean, now: number): string | null {
  if (!readAt) return null;
  return failed ? `Couldn't refresh · as of ${ago(readAt, now)}` : `Updated ${ago(readAt, now)}`;
}

export function sol(n: number | null | undefined, signed = false): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  const abs = Math.abs(n);
  const text = abs >= 100 ? abs.toFixed(0) : abs >= 10 ? abs.toFixed(1) : abs.toFixed(2);
  if (!signed) return `${text} SOL`;
  if (Number(text) === 0) return `0 SOL`;
  return `${n > 0 ? "+" : "-"}${text} SOL`;
}

function minutes(m: number | null): string {
  if (m === null) return "–";
  if (m < 1) return "<1m";
  if (m < 60) return `${Math.round(m)}m`;
  if (m < 48 * 60) return `${(m / 60).toFixed(m < 600 ? 1 : 0)}h`;
  return `${Math.round(m / 1440)}d`;
}

const tone = (n: number | null | undefined) =>
  n === null || n === undefined || n === 0 ? "" : n > 0 ? " up" : " down";

/** The last 24 hours' figures across every trade, open and closed. */
export function StatsStrip({
  stats,
  solUsd,
  solUsdAt,
}: {
  stats: TradeStats;
  solUsd: number | null;
  solUsdAt?: string | null;
}) {
  // The api keeps its last SOL price through failed reads: an old one is named on the dollar figure.
  const solAge = solUsdAgeText(solUsdAt);
  const usdOf = (n: number | null) =>
    n !== null && solUsd ? `${usd(n * solUsd)}${solAge ? ` (SOL price ${solAge})` : ""}` : null;
  const tiles: { label: string; value: string; sub?: string | null; tone?: string; title: string }[] = [
    {
      label: "Trades",
      value: String(stats.trades),
      sub: `${stats.coins} coin${stats.coins === 1 ? "" : "s"} · ${stats.buys} buys`,
      title: `${stats.buys} buys and ${stats.sells} sales in ${stats.coins} coins: what this wallet traded in the last ${stats.hours} hours, wherever it traded`,
    },
    {
      label: "Win rate",
      value: pct(stats.winRatePct),
      sub: stats.closed > 0 ? `of ${stats.closed} closed` : "none closed yet",
      title: "Of the trades sold out of, the share that got back more SOL than they spent (fees included)",
    },
    {
      label: "Realized",
      value: sol(stats.realizedSol, true),
      sub: usdOf(stats.realizedSol),
      tone: tone(stats.realizedSol),
      title:
        "What your sales made or lost against what those coins cost (average cost, fees included): closed trades, and the coins already sold out of open ones",
    },
    {
      label: "Open",
      value: stats.unrealizedSol === null ? "–" : sol(stats.unrealizedSol, true),
      sub: `${stats.open} holding`,
      tone: tone(stats.unrealizedSol),
      title: "What the coins still held would make or lose at their latest price, against what they cost",
    },
    {
      label: "Best",
      value:
        stats.bestMultiple === null
          ? "–"
          : `${stats.bestMultiple.toFixed(stats.bestMultiple >= 10 ? 0 : 2)}x`,
      sub: `median hold ${minutes(stats.medianHoldMinutes)}`,
      title:
        "The best closed trade, as a multiple of the SOL it spent; and the middle closed trade's time held",
    },
    {
      label: "Alerted first",
      value: stats.entries > 0 ? `${stats.calledFirst}/${stats.entries}` : "–",
      sub: "before your buy",
      title:
        "Of the coins you bought into, how many a TrenchScanner model had already alerted on before your buy",
    },
  ];
  return (
    <dl className="trades-stats" aria-label={`Your trades, last ${stats.hours} hours`}>
      {tiles.map((t) => (
        <div key={t.label} className="trades-stat" title={t.title}>
          <dt>{t.label}</dt>
          <dd className={`num${t.tone ?? ""}`}>{t.value}</dd>
          {t.sub && <dd className="faint trades-stat-sub">{t.sub}</dd>}
        </div>
      ))}
      <div className="trades-stat trades-stat-window faint">{stats.hours}h</div>
    </dl>
  );
}

/** One coin traded, as a small alert card: entry, now, the trade's result, and the scan. */
export function TradeCard({ coin, now }: { coin: TradeCoin; now: number }) {
  const card = coin.card;
  const nowMcap = card?.currentMarketCapUsd ?? null;
  const move = change(coin.entryMcapUsd, nowMcap);
  const label = coin.symbol ? `$${coin.symbol}` : shortAddress(coin.mint);
  const openIt = () => {
    if (card) openTokenModal(card, now);
  };
  const scanText =
    coin.scan === "scanned" ? "Scanned" : coin.scan === "scanning" ? "Scanning…" : "Not scanned";
  const note = tradeCardNote(coin, now);
  return (
    <article
      className={`card compact trade-card${card ? " opens" : ""}${coin.closed ? " closed" : ""}`}
      onClick={openIt}
      {...(card && {
        role: "button",
        tabIndex: 0,
        onKeyDown: (e: ReactKeyboardEvent) => {
          if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          openIt();
        },
      })}
      title={card ? `${label}: open the chart, bubble map and details` : "This coin had no market to scan"}
    >
      <header className="card-head">
        <div
          className={`avatar-wrap tone-${coin.pnlPct === null ? "neutral" : coin.pnlPct >= 0 ? "good" : "bad"}`}
        >
          <TokenImage
            url={coin.imageUrl}
            mint={coin.mint}
            size={72}
            width={34}
            height={34}
            className="avatar trade-avatar"
            fallback={
              <span className="avatar trade-avatar placeholder">{(coin.symbol ?? "?").slice(0, 2)}</span>
            }
          />
        </div>
        <div className="card-title">
          <div className="title-row">
            <strong className="symbol" title={coin.name ?? label}>
              {label}
            </strong>
            {coin.calledBefore && (
              <span
                className="trade-called"
                role="img"
                aria-label="TrenchScanner alerted on it before your buy"
                title={`${coin.calledBefore.modelName ?? "A model"} alerted on it ${minutes((Date.parse(coin.entryAt) - Date.parse(coin.calledBefore.at)) / 60_000)} before your buy, score ${coin.calledBefore.confidence.toFixed(0)}`}
              >
                <BrainIcon size={12} />
              </span>
            )}
          </div>
          <div className="meta-row">
            {/* The chain's word wins: a coin the recorded trades call held, but the wallet doesn't hold. */}
            <span
              className={`pill trade-state${coin.mismatch && coin.chainHeld === 0 ? " gone" : coin.closed ? "" : " holding"}`}
            >
              <span className="pill-text">
                {coin.mismatch && coin.chainHeld === 0 ? "Not held" : coin.closed ? "Sold" : "Holding"}
              </span>
            </span>
            <span className="when" title={new Date(coin.entryAt).toLocaleString()}>
              {ago(coin.entryAt, now)}
            </span>
          </div>
        </div>
      </header>
      <div className="card-figures" style={{ "--fig-cols": 2 } as React.CSSProperties}>
        <div className="fig">
          <label>Entry</label>
          <span className="num">{usd(coin.entryMcapUsd)}</span>
        </div>
        <div className="fig">
          <label>Now</label>
          <span className="num">{usd(nowMcap)}</span>
          {move !== null && (
            <small className={`num delta ${move >= 0 ? "up" : "down"}`}>
              {move >= 0 ? "▲" : "▼"} {pct(Math.abs(move))}
            </small>
          )}
        </div>
      </div>
      <div
        className="trade-result"
        title="Your result: SOL back plus what is still held at the latest price, less SOL spent (fees included)"
      >
        <span className={`num trade-pnl${tone(coin.pnlSol)}`}>{sol(coin.pnlSol, true)}</span>
        <span className={`num trade-pnl-pct${tone(coin.pnlPct)}`}>{signedPct(coin.pnlPct)}</span>
      </div>
      {note && (
        <p
          className={`trade-note${coin.mismatch ? " warn" : ""}`}
          title={coin.priceAt ? `Priced ${new Date(coin.priceAt).toLocaleString()}` : undefined}
        >
          {note}
        </p>
      )}
      <div className="trade-foot">
        <span
          className="faint num"
          title={`${coin.buys} buy${coin.buys === 1 ? "" : "s"}, ${coin.sells} sale${coin.sells === 1 ? "" : "s"}`}
        >
          {sol(coin.spentSol)} in
        </span>
        <span className={`faint trade-scan ${coin.scan}`}>{scanText}</span>
      </div>
    </article>
  );
}
