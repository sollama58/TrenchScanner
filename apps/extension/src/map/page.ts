import { isMintAddress } from "../shared/mint";
import { cleanTooltip } from "../shared/tooltip";
import type { CoinAnswer, WindowSetup } from "../shared/types";
import { condense, miniMapBox } from "../panel/miniMap";
import { COIN_CARD_CSS, coinCard } from "./coinCard";
import { siteRequest } from "./siteMap";
import { mountTokenMap } from "@site/tokenMapEmbed";

/**
 * The extension's coin window page (map.html), framed in the coin window on a coin's page
 * (content/mapTab.ts), with two views (user asks 2026-12-08):
 *
 * - Bubble map: the coin's condensed map (panel/miniMap.ts), shown first (user ask 2026-12-17),
 *   with an Expand button to the full map.
 * - Full map: the site's own bubble map, live. Mounted the first time it is opened.
 * - Coin: one card with everything known of the coin, its top holders included (coinCard.ts).
 *
 * For a Pro Mode account its bar also has a ⚡ Trade button that opens TrenchScanner's trade window
 * on the coin (sw.ts openTradeWindow), where the wallet signs: no wallet injects into an extension
 * page, so a trade can't be signed here (user ask 2026-12-08: the button opens the window that
 * trades, in place of a Trade view that only set the trade up).
 *
 * A page of the extension's own, so none of this code or its reads runs in the trading site's
 * page. Its reads go through the service worker, and only while the reader keeps the window on
 * (sw.ts). The Coin view sits in a shadow root of their own, so the site map's styles and
 * its don't meet.
 */

type View = "mini" | "map" | "coin";
const VIEWS: { id: View; label: string }[] = [
  { id: "mini", label: "Bubble map" },
  { id: "map", label: "Full map" },
  { id: "coin", label: "Coin" },
];
/** The card is read again this often while the window shows the condensed map or the Coin view. */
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
  sheet.replaceSync(COIN_CARD_CSS);
  pane.adoptedStyleSheets = [sheet];
  // The condensed map's own stylesheet (static/cmap.css), as the panel loads it.
  const cmapCss = el("link");
  cmapCss.rel = "stylesheet";
  cmapCss.href = chrome.runtime.getURL("cmap.css");
  pane.append(cmapCss);
  const paneBody = el("div", "pane-body");
  pane.append(paneBody);

  let view: View = "mini";
  let mapMounted = false;
  let setup: WindowSetup | null = null;
  let answer: CoinAnswer | null = null;
  let readAt = 0;
  let reading = false;

  const buttons = VIEWS.map(({ id, label }) => {
    const b = el("button", `view ${id}`, label);
    b.type = "button";
    b.addEventListener("click", () => {
      view = id;
      draw();
      void readCoin();
    });
    bar.append(b);
    return { id, b };
  });

  // Shown once the account is known to have Pro Mode.
  const tradeButton = el("button", "view trade", "⚡ Trade ↗");
  tradeButton.type = "button";
  tradeButton.title = "Open TrenchScanner's trade window on this coin, where your Pro wallet signs";
  tradeButton.hidden = true;
  tradeButton.addEventListener("click", () => {
    void ask<{ ok: boolean }>({ type: "tradeWindow", mint }).then((r) => {
      if (r?.ok) return;
      tradeButton.title =
        "Couldn't open the trade window. Check the extension is connected with a Pro account.";
    });
  });
  bar.append(tradeButton);
  void ask<boolean>({ type: "pro" }).then((isPro) => {
    tradeButton.hidden = isPro !== true;
  });

  async function readCoin(): Promise<void> {
    if (view === "map" || reading || document.visibilityState !== "visible") return;
    if (answer && Date.now() - readAt < COIN_MS) return;
    reading = true;
    // Stamped when asked, not answered: stamped on the answer, the next tick found it under
    // COIN_MS old and skipped, so the coin refreshed every other tick (audit 2026-12-08).
    const askedAt = Date.now();
    const [s, a] = await Promise.all([
      setup ? Promise.resolve(setup) : ask<WindowSetup>({ type: "windowSetup" }),
      ask<CoinAnswer>({ type: "coin", mint }),
    ]);
    reading = false;
    // Cleaned here too: a display choice missing from an older save falls back to its default.
    if (s) setup = { settings: s.settings, tooltip: cleanTooltip(s.tooltip) };
    answer = a ?? { token: null, map: null, problem: "offline" };
    readAt = askedAt;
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

  function draw(): void {
    for (const { id, b } of buttons) {
      b.classList.toggle("on", id === view);
      b.setAttribute("aria-pressed", String(id === view));
    }
    // The map stays mounted while hidden, so it keeps following the coin live.
    mapBox.hidden = view !== "map";
    paneHost.hidden = view === "map";
    if (view === "coin") paneBody.replaceChildren(...coinPane());
    if (view === "mini") paneBody.replaceChildren(...miniPane());
    if (view === "map" && !mapMounted) {
      mapMounted = true;
      mountTokenMap(mapBox, mint, siteRequest);
    }
  }

  function miniPane(): Node[] {
    if (!answer || !setup) return [el("p", "status", "Reading the coin…")];
    const off = unconnected();
    if (off) return off;
    const expand = el("button", "expand", "⤢ Expand full bubble map");
    expand.type = "button";
    const open = () => {
      view = "map";
      draw();
    };
    expand.addEventListener("click", open);
    const box = miniMapBox(answer.map ? condense(answer.map) : null, setup.settings);
    box.addEventListener("click", open);
    box.title = "Open the full bubble map";
    return [box, expand];
  }

  draw();
  void readCoin();
  window.setInterval(() => void readCoin(), COIN_MS);
  document.addEventListener("visibilitychange", () => void readCoin());
}

const mint = new URLSearchParams(location.search).get("mint") ?? "";
if (isMintAddress(mint)) mountWindow(mint);
else document.getElementById("map")!.textContent = "Not a coin address.";
