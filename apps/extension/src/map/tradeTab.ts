import { usd } from "../panel/card";
import type { BuddyCoin, OverlayToken } from "../shared/types";

/**
 * The coin window's Trade tab (user ask 2026-12-08, user decision: the tab sets the trade up, a
 * pop-up signs it). It shows the account's position in the coin (Trade Buddy's read: held, spent,
 * PnL), lets the reader pick a buy in SOL or a share to sell, and its button opens TrenchScanner's
 * trade window (sw.ts openTradeWindow) with that filled in, where the reader confirms and the wallet
 * signs. Wallets only connect to ordinary web pages, never to an extension's, so nothing is signed
 * here. Pro Mode accounts only, as on the site.
 */

export const BUY_PRESETS = [0.1, 0.25, 0.5, 1, 2] as const;
export const SELL_PRESETS = [25, 50, 100] as const;
/** The site fills a buy of up to this much (its tradeLink.ts MAX_LINK_BUY_SOL). */
export const MAX_BUY_SOL = 100;

export interface TradeTabState {
  side: "buy" | "sell";
  buySol: number;
  sellPct: number;
}

export const DEFAULT_TRADE: TradeTabState = { side: "buy", buySol: 0.25, sellPct: 50 };

/** A buy amount typed in: a positive number of SOL up to MAX_BUY_SOL, else null. */
export function readBuy(text: string): number | null {
  const n = Number(text.trim().replace(",", "."));
  return Number.isFinite(n) && n > 0 && n <= MAX_BUY_SOL ? Math.round(n * 1e4) / 1e4 : null;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const sol = (n: number | null | undefined) =>
  n === null || n === undefined ? "–" : `${n >= 10 ? n.toFixed(1) : n.toFixed(n >= 1 ? 2 : 3)} SOL`;

function position(coin: BuddyCoin | null): HTMLElement {
  const box = el("div", "pos");
  if (!coin || (coin.closed && coin.held <= 0)) {
    box.classList.add("none");
    box.append(
      el("b", "", coin ? "Sold out" : "No position"),
      el(
        "span",
        "",
        coin
          ? `Bought ${sol(coin.spentSol)}, sold for ${sol(coin.gotSol)}.`
          : "Your linked wallets don't hold this coin.",
      ),
    );
    return box;
  }
  const pnl = coin.pnlPct;
  const tone = pnl === null ? "" : pnl >= 0 ? "up" : "down";
  const grid = el("div", "pgrid");
  const cell = (k: string, v: string, cls = "") => {
    const c = el("div", "pcell");
    c.append(el("span", "k", k), el("b", `v ${cls}`.trim(), v));
    return c;
  };
  grid.append(
    cell("PnL", pnl === null ? "–" : `${pnl >= 0 ? "+" : ""}${Math.round(pnl)}%`, tone),
    cell("PnL SOL", coin.pnlSol === null ? "–" : `${coin.pnlSol >= 0 ? "+" : ""}${sol(coin.pnlSol)}`, tone),
    cell("Spent", sol(coin.spentSol)),
    cell("Entry MC", usd(coin.entryMcapUsd)),
  );
  box.append(grid);
  return box;
}

/** The whole tab. `go` opens the trade window with what was set up. */
export function tradeTab(opts: {
  pro: boolean | null;
  token: OverlayToken | null;
  coin: BuddyCoin | null;
  state: TradeTabState;
  onState: (s: TradeTabState) => void;
  go: (fill: { buy?: number; sell?: number }) => void;
}): HTMLElement {
  const box = el("div", "trade");
  if (opts.pro === null) {
    box.append(el("p", "status", "Checking your account…"));
    return box;
  }
  if (!opts.pro) {
    const card = el("div", "pro");
    card.append(
      el("b", "", "⚡ Trading needs Pro Mode"),
      el(
        "p",
        "",
        "With Pro Mode, this tab buys and sells any coin: set it up here and confirm in TrenchScanner's trade window, where your own wallet signs.",
      ),
    );
    const a = el("a", "", "See Pro Mode on TrenchScanner ↗");
    a.href = "https://trenchscanner.app/#settings";
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    card.append(a);
    box.append(card);
    return box;
  }
  const { state } = opts;
  const mcap = opts.token?.liveMcapUsd ?? opts.token?.stats?.marketCapUsd ?? null;
  const top = el("div", "thead");
  top.append(el("span", "k", "Market cap"), el("b", "", usd(mcap)));
  box.append(top, position(opts.coin));

  const sides = el("div", "sides");
  for (const side of ["buy", "sell"] as const) {
    const b = el(
      "button",
      `side ${side}${state.side === side ? " on" : ""}`,
      side === "buy" ? "Buy" : "Sell",
    );
    b.type = "button";
    b.setAttribute("aria-pressed", String(state.side === side));
    b.addEventListener("click", () => opts.onState({ ...state, side }));
    sides.append(b);
  }
  box.append(sides);

  const presets = el("div", "presets");
  if (state.side === "buy") {
    for (const amount of BUY_PRESETS) {
      const b = el("button", `preset${state.buySol === amount ? " on" : ""}`, `${amount}`);
      b.type = "button";
      b.title = `${amount} SOL`;
      b.addEventListener("click", () => opts.onState({ ...state, buySol: amount }));
      presets.append(b);
    }
    const custom = el("label", "custom");
    const input = el("input");
    input.type = "text";
    input.inputMode = "decimal";
    input.placeholder = "Custom";
    input.setAttribute("aria-label", "SOL to spend");
    if (!(BUY_PRESETS as readonly number[]).includes(state.buySol)) input.value = String(state.buySol);
    input.addEventListener("change", () => {
      const n = readBuy(input.value);
      if (n !== null) opts.onState({ ...state, buySol: n });
      else input.value = "";
    });
    custom.append(input, el("span", "", "SOL"));
    presets.append(custom);
  } else {
    for (const pct of SELL_PRESETS) {
      const b = el("button", `preset${state.sellPct === pct ? " on" : ""}`, `${pct}%`);
      b.type = "button";
      b.addEventListener("click", () => opts.onState({ ...state, sellPct: pct }));
      presets.append(b);
    }
  }
  box.append(presets);

  const holds = !!opts.coin && opts.coin.held > 0 && !opts.coin.closed;
  const go = el(
    "button",
    `go ${state.side}`,
    state.side === "buy" ? `Buy ${state.buySol} SOL →` : `Sell ${state.sellPct}% →`,
  );
  go.type = "button";
  if (state.side === "sell" && opts.coin && !holds) {
    go.disabled = true;
    go.title = "Your linked wallets don't hold this coin";
  }
  go.addEventListener("click", () =>
    opts.go(state.side === "buy" ? { buy: state.buySol } : { sell: state.sellPct }),
  );
  box.append(
    go,
    el(
      "p",
      "fine",
      "Opens TrenchScanner's trade window with this filled in. Check it there and your wallet signs; only the wallet on your Pro account can. Slippage and priority are your TrenchScanner trade settings.",
    ),
  );
  return box;
}

export const TRADE_CSS = `
.trade { display: flex; flex-direction: column; gap: 10px; padding: 4px 2px 14px; }
.thead { display: flex; justify-content: space-between; align-items: baseline; padding: 0 4px; }
.thead .k { color: var(--dim); font-size: 10.5px; text-transform: uppercase; letter-spacing: .08em; }
.thead b { font: 700 16px ui-monospace, Menlo, monospace; }
.pos { border-radius: 12px; padding: 10px 12px; background: var(--card); border: 1px solid var(--line2); }
.pos.none { display: flex; flex-direction: column; gap: 2px; color: var(--dim); font-size: 12px; }
.pos.none b { color: var(--soft); font-size: 13px; }
.pgrid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 12px; }
.pcell { display: flex; flex-direction: column; gap: 1px; }
.pcell .k { color: var(--dim); font-size: 11px; }
.pcell .v { font: 700 14px ui-monospace, Menlo, monospace; }
.v.up { color: var(--ok); } .v.down { color: var(--hi); }
.sides { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 3px; border-radius: 11px; background: var(--card); border: 1px solid var(--line2); }
.side { all: unset; cursor: pointer; text-align: center; padding: 7px 0; border-radius: 8px; font-weight: 700; color: var(--dim); }
.side:hover { color: var(--ink); }
.side.buy.on { color: #07210f; background: linear-gradient(135deg, #4ef09a, #22c46d); box-shadow: 0 6px 18px -8px rgba(61,220,132,.7); }
.side.sell.on { color: #2a0710; background: linear-gradient(135deg, #ff8a9b, #ff5470); box-shadow: 0 6px 18px -8px rgba(255,84,112,.7); }
.presets { display: flex; flex-wrap: wrap; gap: 6px; }
.preset { all: unset; cursor: pointer; min-width: 44px; text-align: center; padding: 6px 10px; border-radius: 9px; font: 600 12.5px ui-monospace, Menlo, monospace;
  color: var(--soft); background: var(--card); border: 1px solid var(--line2); }
.preset:hover { color: var(--ink); border-color: #3a3f4e; }
.preset.on { color: var(--ink); border-color: #ffd166; box-shadow: 0 0 0 1px rgba(255,209,102,.35) inset; }
.custom { display: inline-flex; align-items: center; gap: 4px; padding: 0 8px; border-radius: 9px; background: var(--card); border: 1px solid var(--line2); }
.custom input { all: unset; width: 58px; padding: 6px 0; font: 600 12.5px ui-monospace, Menlo, monospace; color: var(--ink); }
.custom span { color: var(--dim); font-size: 11px; }
.custom:focus-within { border-color: #ffd166; }
.go { all: unset; cursor: pointer; text-align: center; padding: 11px 0; border-radius: 11px; font-weight: 800; font-size: 14px; letter-spacing: .01em; }
.go.buy { color: #07210f; background: linear-gradient(135deg, #4ef09a, #22c46d); box-shadow: 0 10px 24px -12px rgba(61,220,132,.8); }
.go.sell { color: #2a0710; background: linear-gradient(135deg, #ff8a9b, #ff5470); box-shadow: 0 10px 24px -12px rgba(255,84,112,.8); }
.go:hover { filter: brightness(1.06); }
.go:focus-visible, .side:focus-visible, .preset:focus-visible { outline: 2px solid #ffd166; outline-offset: 2px; }
.go:disabled { cursor: not-allowed; filter: grayscale(.8) brightness(.7); }
.fine { margin: 0; color: var(--dim); font-size: 11.5px; line-height: 1.45; padding: 0 2px; }
.pro { display: flex; flex-direction: column; gap: 6px; padding: 14px; border-radius: 12px;
  background: radial-gradient(120% 80% at 0% 0%, rgba(255,209,102,.12), transparent 60%), var(--card); border: 1px solid rgba(255,209,102,.35); }
.pro b { color: #ffd166; }
.pro p { margin: 0; color: var(--soft); font-size: 12.5px; }
.pro a { color: #3fd7c9; font-weight: 600; text-decoration: none; font-size: 12.5px; }
`;
