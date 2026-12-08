import { ApiError } from "../api";
import { usePolling } from "../hooks";
import { useCanSignTrades, useProState, useProWallet } from "../proTrade";
import { compactSol, spendBalancesShown, useWalletBalance } from "../walletBalance";
import { usd } from "../format";
import type { TradeCoin } from "./TradesDrawer";
import { ArrowRightIcon, WalletIcon } from "./Icons";

/** GET /pro/trades?view=portfolio: the part the widget reads (PortfolioTab has the rest). */
interface PortfolioRead {
  open: TradeCoin[];
  solUsd: number | null;
}

/** The sidebar reads positions less often than the Live tab's market bar does. */
const POLL_MS = 60_000;

/** The open coins with a told PnL, summed: null when none can be told. */
export function openPnlSol(open: readonly TradeCoin[]): number | null {
  const told = open.filter((c) => !c.closed && c.held > 0 && c.pnlSol !== null && !c.mismatch);
  return told.length === 0 ? null : told.reduce((sum, c) => sum + (c.pnlSol ?? 0), 0);
}

/** "+1.92 SOL", "−0.40 SOL". */
export function signedSol(sol: number): string {
  const digits = Math.abs(sol) < 1 ? 3 : 2;
  const text = Math.abs(sol).toLocaleString("en-US", {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  });
  return `${sol > 0 ? "+" : sol < 0 ? "−" : ""}${text} SOL`;
}

/**
 * The sidebar's portfolio card (Ember redesign, user ask 2026-12-08): the wallet's SOL, its dollar
 * value and the open positions' PnL, a click from the Portfolio page. Pro Mode wallets only; anyone
 * else gets a line saying what turns it on.
 */
export function PortfolioWidget({
  guest,
  onOpen,
  onConnect,
  onSettings,
}: {
  guest: boolean;
  /** Opens the Portfolio page (Pro Mode only). */
  onOpen?: () => void;
  onConnect: () => void;
  onSettings: () => void;
}) {
  const wallet = useProWallet();
  if (guest)
    return (
      <PortfolioEmpty
        text="Connect a wallet to see your SOL and open positions here."
        action="Connect wallet"
        onClick={onConnect}
      />
    );
  if (!wallet || !onOpen)
    return (
      <PortfolioEmpty
        text="Turn on Pro Mode to trade from here and follow your positions."
        action="Open Settings"
        onClick={onSettings}
      />
    );
  return <ProPortfolio wallet={wallet} onOpen={onOpen} />;
}

function ProPortfolio({ wallet, onOpen }: { wallet: string; onOpen: () => void }) {
  // The SOL reading only where the header showed it: a Pro wallet this browser can sign for.
  const pro = useProState();
  const canSign = useCanSignTrades(pro?.wallet ?? null);
  const balanceShown = spendBalancesShown(!!pro?.pro, canSign);
  const { balance } = useWalletBalance(balanceShown, false);
  const { data, error } = usePolling<PortfolioRead>("/pro/trades?view=portfolio", POLL_MS, wallet);
  const lamports = balance?.solLamports ?? null;
  const sol = lamports !== null ? Number(lamports) / 1e9 : null;
  const open = data ? data.open.filter((c) => !c.closed && c.held > 0) : [];
  const pnl = data ? openPnlSol(open) : null;
  const solUsd = data?.solUsd ?? null;
  const offPro = error instanceof ApiError && error.status === 404;
  return (
    <button
      type="button"
      className="sb-portfolio"
      onClick={onOpen}
      title="Open Portfolio: every position, with its trades"
    >
      <span className="sb-portfolio-head">
        <span className="sb-eyebrow">Portfolio</span>
        <span className="sb-portfolio-open">
          {offPro ? "Pro Mode off" : data ? `${open.length} open` : "…"}
        </span>
      </span>
      {balanceShown ? (
        <>
          <span className="sb-portfolio-sol num">
            {lamports !== null ? compactSol(lamports) : "–"} <small>SOL</small>
          </span>
          <span className="sb-portfolio-row num">
            <span className="sb-portfolio-usd">
              {sol !== null && solUsd !== null ? usd(sol * solUsd) : ""}
            </span>
            {pnl !== null && <span className={pnl >= 0 ? "up" : "down"}>{signedSol(pnl)} open</span>}
          </span>
        </>
      ) : (
        // No wallet this browser can sign with, so no balance read: the open positions' PnL leads.
        <>
          <span className={`sb-portfolio-sol num${pnl === null ? "" : pnl >= 0 ? " up" : " down"}`}>
            {pnl !== null ? signedSol(pnl) : "–"}
          </span>
          <span className="sb-portfolio-row">
            <span className="sb-portfolio-usd">
              {pnl !== null && solUsd !== null
                ? `${usd(Math.abs(pnl) * solUsd)} on open positions`
                : "On open positions"}
            </span>
          </span>
        </>
      )}
      <span className="sb-portfolio-go">
        Positions <ArrowRightIcon size={12} />
      </span>
    </button>
  );
}

function PortfolioEmpty({ text, action, onClick }: { text: string; action: string; onClick: () => void }) {
  return (
    <div className="sb-portfolio empty">
      <span className="sb-portfolio-head">
        <span className="sb-eyebrow">Portfolio</span>
        <WalletIcon size={14} />
      </span>
      <p>{text}</p>
      <button type="button" className="sb-pill-btn" onClick={onClick}>
        {action}
      </button>
    </div>
  );
}
