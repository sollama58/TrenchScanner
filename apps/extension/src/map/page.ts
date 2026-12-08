import { isMintAddress } from "../shared/mint";
import { cleanTooltip } from "../shared/tooltip";
import type { BuddyRead, CoinAnswer, WindowSetup } from "../shared/types";
import { COIN_CARD_CSS, coinCard } from "./coinCard";
import { DEFAULT_TRADE, TRADE_CSS, tradeTab, type TradeTabState } from "./tradeTab";
import { siteRequest } from "./siteMap";
import { mountTokenMap } from "@site/tokenMapEmbed";

/**
 * The extension's coin window page (map.html), framed in the coin window on a coin's page
 * (content/mapTab.ts), with three views (user asks 2026-12-08):
 *
 * - Bubble map: the site's own bubble map, live.
 * - Coin: one card with everything known of the coin, its top holders included (coinCard.ts).
 * - Trade: the account's position, and a buy or sale to set up, which TrenchScanner's trade window
 *   opens filled in for the wallet to sign (tradeTab.ts). Pro Mode accounts trade; others see why not.
 *
 * A page of the extension's own, so none of this code or its reads runs in the trading site's
 * page. Its reads go through the service worker, and only while the reader keeps the window on
 * (sw.ts). The Coin and Trade views sit in a shadow root of their own, so the site map's styles and
 * theirs don't meet.
 */

type View = "map" | "coin" | "trade";
const VIEWS: { id: View; label: string }[] = [
  { id: "map", label: "Bubble map" },
  { id: "coin", label: "Coin" },
  { id: "trade", label: "⚡ Trade" },
];
/** The card is read again this often while the window shows the Coin or Trade view. */
const COIN_MS = 30_000;

const ask = <T>(message: unknown) =>
  (chrome.runtime.sendMessage(message) as Promise<T | null>).catch(() => null);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function mountWindow(mint: string): void {
  const bar = document.getElementById("views")!;
  const mapBox = document.getElementById("map")!;
  const paneHost = document.getElementById("pane")!;
  const pane = paneHost.attachShadow({ mode: "open" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`${COIN_CARD_CSS}\n${TRADE_CSS}`);
  pane.adoptedStyleSheets = [sheet];
  const paneBody = el("div", "pane-body");
  pane.append(paneBody);

  let view: View = "map";
  let setup: WindowSetup | null = null;
  let answer: CoinAnswer | null = null;
  let readAt = 0;
  let reading = false;
  let pro: boolean | null = null;
  let buddy: BuddyRead | null = null;
  let trade: TradeTabState = DEFAULT_TRADE;

  const buttons = VIEWS.map(({ id, label }) => {
    const b = el("button", `view ${id}`, label);
    b.type = "button";
    b.addEventListener("click", () => {
      view = id;
      draw();
      void readCoin();
      if (id === "trade") void readTrade();
    });
    bar.append(b);
    return { id, b };
  });

  async function readCoin(): Promise<void> {
    if (view === "map" || reading || document.visibilityState !== "visible") return;
    if (answer && Date.now() - readAt < COIN_MS) return;
    reading = true;
    const [s, a] = await Promise.all([
      setup ? Promise.resolve(setup) : ask<WindowSetup>({ type: "windowSetup" }),
      ask<CoinAnswer>({ type: "coin", mint }),
    ]);
    reading = false;
    // Cleaned here too: a display choice missing from an older save falls back to its default.
    if (s) setup = { settings: s.settings, tooltip: cleanTooltip(s.tooltip) };
    answer = a ?? { token: null, map: null, problem: "offline" };
    readAt = Date.now();
    draw();
  }

  async function readTrade(): Promise<void> {
    const [isPro, read] = await Promise.all([
      ask<boolean>({ type: "pro" }),
      ask<BuddyRead>({ type: "buddy" }),
    ]);
    pro = isPro === true;
    buddy = read;
    draw();
  }

  /** Not connected, or the key was refused: nothing can be read until the panel connects. */
  const unconnected = () =>
    answer?.problem === "disconnected" || answer?.problem === "refused"
      ? [el("p", "status warn", "Connect the extension in its side panel to read this coin.")]
      : null;

  function coinPane(): Node[] {
    if (!answer || !setup) return [el("p", "status", "Reading the coin…")];
    const off = unconnected();
    if (off) return off;
    const parts: Node[] = [];
    if (answer.problem === "offline")
      parts.push(el("p", "status warn", "Can't reach TrenchScanner. Retrying…"));
    parts.push(coinCard(mint, answer.token, answer.map, setup.settings, setup.tooltip));
    return parts;
  }

  function tradePane(): Node[] {
    const off = unconnected();
    if (off) return off;
    const coin = buddy?.buddy?.coins.find((c) => c.mint === mint) ?? null;
    return [
      tradeTab({
        pro,
        token: answer?.token ?? null,
        coin,
        state: trade,
        onState: (s) => {
          trade = s;
          draw();
        },
        go: (fill) => void ask({ type: "tradeWindow", mint, ...fill }),
      }),
    ];
  }

  function draw(): void {
    for (const { id, b } of buttons) {
      b.classList.toggle("on", id === view);
      b.setAttribute("aria-pressed", String(id === view));
    }
    // The map stays mounted while hidden, so it keeps following the coin live.
    mapBox.hidden = view !== "map";
    paneHost.hidden = view === "map";
    if (view === "coin") paneBody.replaceChildren(...coinPane());
    else if (view === "trade") paneBody.replaceChildren(...tradePane());
  }

  mountTokenMap(mapBox, mint, siteRequest);
  draw();
  window.setInterval(() => void readCoin(), COIN_MS);
  document.addEventListener("visibilitychange", () => void readCoin());
}

const mint = new URLSearchParams(location.search).get("mint") ?? "";
if (isMintAddress(mint)) mountWindow(mint);
else document.getElementById("map")!.textContent = "Not a coin address.";
