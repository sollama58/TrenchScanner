import { useEffect, useState } from "react";
import { useNow } from "../hooks";
import { burnWallet } from "../burn";
import { shortAddress } from "../format";
import { useCanSignTrades, useProState } from "../proTrade";
import { walletMatchesShort, type TradeWindowLink } from "../tradeLink";
import { onWalletsChanged } from "../wallet";
import { PastedCoin } from "./QuickTradeDrawer";
import { BoltIcon, CrownIcon, ExternalIcon, LogoMark } from "./Icons";

/**
 * The browser extension's Pro trade window (user ask 2026-12-08): the site opened by the extension
 * as a small pop-up beside Axiom, Terminal or GMGN (`?tradeWindow=<mint>`, tradeLink.ts), showing
 * only that coin's trade view, the Quick Trade panel's own (QuickTradeDrawer's PastedCoin: price,
 * market, position and PnL, then the Trade panel to buy, sell and set slippage).
 *
 * The wallet signs here, on TrenchScanner's own page, as for every Pro trade: wallets only connect
 * to ordinary web pages, and signing in the trading site's page would hand the trade to its
 * scripts. Every check of the Trade panel stands: the wallet that signs must be the one signed in
 * (proTrade.ts accountFor) and the built swap must have it pay (its payer check). On top, the
 * window says which wallet will sign, and warns when the extension is connected to another
 * account than this browser's session.
 */
export function TradeWindow({ link, wallet }: { link: TradeWindowLink; wallet: string }) {
  const now = useNow(20_000);
  const pro = useProState();
  const owner = pro?.wallet ?? null;
  const canSign = useCanSignTrades(owner);
  const ready = useWalletReady(owner);
  const otherAccount = link.expect !== null && !walletMatchesShort(wallet, link.expect);

  // Marks the page as the pop-up. Not "trade-window-body": that is the panel's class below, and on
  // <body> it framed the whole window (audit 2026-12-08).
  useEffect(() => {
    document.body.classList.add("trade-window-page");
    return () => document.body.classList.remove("trade-window-page");
  }, []);

  return (
    <div className="trade-window">
      <header className="trade-window-head">
        <span className="trade-window-brand">
          <LogoMark size={20} />
          <span>
            Trench<b>Scanner</b>
          </span>
          <span className="trade-window-tag">
            <BoltIcon size={12} /> Trade
          </span>
        </span>
        <a
          className="ghost small trade-window-full"
          href={`/?token=${encodeURIComponent(link.mint)}`}
          target="_blank"
          rel="noopener noreferrer"
          title="Open the coin's full token window on TrenchScanner"
        >
          Full view <ExternalIcon size={12} />
        </a>
      </header>

      {otherAccount && (
        <p className="notice small trade-window-warn" role="alert">
          The extension is connected to {link.expect}, but this browser is signed in to TrenchScanner as{" "}
          {shortAddress(wallet)}. Trades here are signed by {shortAddress(wallet)}.
        </p>
      )}

      {!owner ? (
        <section className="sage-card tm-term-pro trade-window-pro" aria-label="Pro Mode">
          <h4>
            <CrownIcon size={14} /> Trading here needs Pro Mode
          </h4>
          <p className="muted small">
            {shortAddress(wallet)} doesn&apos;t have Pro Mode. With it, this window buys and sells any coin
            from the extension, signed by your own wallet.
          </p>
          <a className="tm-term-pro-go" href="/#settings" target="_blank" rel="noopener noreferrer">
            See Pro Mode in Settings
          </a>
        </section>
      ) : (
        <>
          <div
            className={`trade-window-wallet${canSign ? (ready ? " ready" : " connect") : " missing"}`}
            role="status"
          >
            <span className="trade-window-dot" aria-hidden="true" />
            {!canSign ? (
              <span>
                No wallet in this browser can sign for {shortAddress(owner)}, your Pro wallet. Open your
                wallet extension, unlock it and switch to that account.
              </span>
            ) : ready ? (
              <span>
                Signing with {ready} · <b className="num">{shortAddress(owner)}</b>, your Pro wallet
              </span>
            ) : (
              <span>
                Your wallet asks to connect {shortAddress(owner)} on the first trade. Any other account is
                refused.
              </span>
            )}
          </div>
          <div className="trade-window-body">
            <PastedCoin mint={link.mint} now={now} fill={link.fill} />
          </div>
        </>
      )}
      <p className="faint small trade-window-foot">
        Not financial advice. Memecoins can go to zero in minutes. <a href="/legal.html">Legal</a>
      </p>
    </div>
  );
}

/**
 * The name of the wallet that will sign, once it has the Pro wallet's account connected; null while
 * it doesn't (it will ask on the first trade) or no wallet can sign.
 */
function useWalletReady(owner: string | null): string | null {
  const read = () => {
    if (!owner) return null;
    const w = burnWallet(owner);
    return w && w.wallet.accounts.some((a) => a.address === owner) ? w.name : null;
  };
  const [ready, setReady] = useState(read);
  useEffect(() => {
    const refresh = () => setReady(read());
    refresh();
    const off = onWalletsChanged(refresh);
    window.addEventListener("focus", refresh);
    const id = window.setInterval(refresh, 3_000);
    return () => {
      off();
      window.removeEventListener("focus", refresh);
      window.clearInterval(id);
    };
  }, [owner]);
  return ready;
}
