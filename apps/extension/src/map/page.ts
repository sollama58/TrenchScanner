import { isMintAddress } from "../shared/mint";
import { colorsOf, signalLook } from "../shared/tooltip";
import { verdictFor } from "../shared/verdict";
import { blockTotals } from "../shared/holders";
import { holderList } from "../panel/coin";
import { tokenCard } from "../panel/card";
import type { CoinAnswer, WindowSetup } from "../shared/types";
import { siteRequest } from "./siteMap";
import { mountTokenMap } from "@site/tokenMapEmbed";

/**
 * The extension's coin window page (map.html), framed in the coin window on a coin's page
 * (content/mapTab.ts), with three views (user ask 2026-12-08):
 *
 * - Map: the site's own bubble map, live, as before.
 * - Coin: the coin's TrenchScanner card, the one the panel's Look up shows (models and filters
 *   that called it, the AI's verdict, market cap since the alert, safety screen, dev history and
 *   the reader's flags).
 * - Holders: its top holders with the holder markers' tags (clusters, Block 0 and Block 1 snipers,
 *   fresh, CEX, dev ties), and the launch blocks' totals among them.
 *
 * A page of the extension's own, so none of this code or its reads runs in the trading site's
 * page. Its reads go through the service worker, and only while the reader keeps the window on
 * (sw.ts). The card and holder views sit in a shadow root with the panel's stylesheet
 * (build.mjs panel-shadow.css), so the site map's styles and the panel's don't meet.
 */

type View = "map" | "coin" | "holders";
const VIEWS: { id: View; label: string }[] = [
  { id: "map", label: "Bubble map" },
  { id: "coin", label: "Coin" },
  { id: "holders", label: "Holders" },
];
/** The card and holders are read again this often while the window shows them. */
const COIN_MS = 30_000;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const BLOCK_LABEL = { 0: "Block 0", 1: "Block 1", null: "Block 0/1" } as const;

function mountWindow(mint: string): void {
  const bar = document.getElementById("views")!;
  const mapBox = document.getElementById("map")!;
  const paneHost = document.getElementById("pane")!;
  const pane = paneHost.attachShadow({ mode: "open" });
  const paneBody = el("div", "pane-body");
  pane.append(paneBody);
  void fetch(chrome.runtime.getURL("panel-shadow.css"))
    .then((r) => r.text())
    .then((css) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(
        `${css}\n:host { display: block; min-width: 0; background: transparent; }\n.pane-body { padding: 8px 10px 12px; }`,
      );
      pane.adoptedStyleSheets = [sheet];
    })
    .catch(() => undefined);

  let view: View = "map";
  let setup: WindowSetup | null = null;
  let answer: CoinAnswer | null = null;
  let readAt = 0;
  let reading = false;

  const buttons = VIEWS.map(({ id, label }) => {
    const b = el("button", "view", label);
    b.type = "button";
    b.addEventListener("click", () => {
      view = id;
      draw();
      void readCoin();
    });
    bar.append(b);
    return { id, b };
  });

  async function readCoin(): Promise<void> {
    if (view === "map" || reading || document.visibilityState !== "visible") return;
    if (answer && Date.now() - readAt < COIN_MS) return;
    reading = true;
    try {
      const [s, a] = await Promise.all([
        setup
          ? Promise.resolve(setup)
          : (chrome.runtime.sendMessage({ type: "windowSetup" }) as Promise<WindowSetup | null>),
        chrome.runtime.sendMessage({ type: "coin", mint }) as Promise<CoinAnswer | null>,
      ]);
      setup = s ?? setup;
      answer = a ?? { token: null, map: null, problem: "offline" };
      readAt = Date.now();
    } catch {
      answer = { token: null, map: null, problem: "offline" };
    } finally {
      reading = false;
    }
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
    if (!answer.token) {
      parts.push(
        el(
          "p",
          "note",
          "No card for this coin: TrenchScanner hasn't stored it yet, or it isn't on the feed and opens only with a lookup on TrenchScanner.",
        ),
      );
      return parts;
    }
    const verdict = verdictFor(answer.token, setup.settings);
    const card = tokenCard(answer.token, verdict, setup.settings);
    const { colors } = signalLook(setup.tooltip, verdict.modelId, verdict.filterId);
    card.style.setProperty("--model", colors.model);
    card.style.setProperty("--filter", colors.filter);
    parts.push(card);
    return parts;
  }

  function holdersPane(): Node[] {
    if (!answer || !setup) return [el("p", "status", "Reading the holders…")];
    const off = unconnected();
    if (off) return off;
    const map = answer.map;
    if (!map || map.holders.length === 0) return [el("p", "note", "No holder reading for this coin yet.")];
    const parts: Node[] = [];
    const blocks = blockTotals(map);
    if (blocks.length > 0) {
      const line = el("p", "note");
      line.textContent = blocks
        .map(
          (b) =>
            `${BLOCK_LABEL[`${b.block}` as "0" | "1" | "null"]}: ${b.count} wallet${b.count === 1 ? "" : "s"}, ${b.pct.toFixed(1)}%`,
        )
        .join(" · ");
      parts.push(line);
    }
    parts.push(holderList(map, colorsOf(setup.tooltip)));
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
    else if (view === "holders") paneBody.replaceChildren(...holdersPane());
  }

  mountTokenMap(mapBox, mint, siteRequest);
  draw();
  window.setInterval(() => void readCoin(), COIN_MS);
  document.addEventListener("visibilitychange", () => void readCoin());
}

const mint = new URLSearchParams(location.search).get("mint") ?? "";
if (isMintAddress(mint)) mountWindow(mint);
else document.getElementById("map")!.textContent = "Not a coin address.";
