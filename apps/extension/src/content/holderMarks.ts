import { mintsIn } from "../shared/mint";
import { colorsOf, type TooltipPrefs } from "../shared/tooltip";
import { holderTags, type HolderTag } from "../shared/holders";
import type { OverlayBubbleHolder, OverlayBubbleMap, Site } from "../shared/types";
import { isTokenPage, pageMint } from "./tokenPage";

/**
 * Our wallet markers on a coin's page (user ask 2026-10-25): beside each wallet the page names
 * that is among the coin's top holders on TrenchScanner's bubble map, a small chip with what the
 * map knows of it (its cluster, same-minute funding, sniper, fresh or block-zero wallet, CEX
 * funding, ties to the dev). A chip opens the bubble map tab. The holders list is the target, but
 * any place on the page that names such a wallet gets one, the trades list included.
 *
 * A wallet is found by a link naming it in full (an explorer or the site's own wallet page), or by
 * text that is the full address or its short form ("2Q3j…PryF") matching one top holder only. The
 * chips sit in closed shadow roots and are written with DOM calls only.
 */

/** The coin's map is read again this often while its page is open. */
const MAP_MS = 60_000;
/** The page is looked over at most this often, however much it re-renders. */
const SCAN_MS = 600;
/** A short form: up to 6 characters, an ellipsis, up to 6 characters. */
const SHORT = /^([1-9A-HJ-NP-Za-km-z]{3,6})\s?(?:\.{2,3}|…)\s?([1-9A-HJ-NP-Za-km-z]{3,6})$/;
const FULL = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * The tags sit above the wallet's name, inside its row (user ask 2026-12-08: beside it they pushed
 * the name aside). The host takes no room: a zero-size box at the start of the name, its tags
 * drawn upward from there, so the site's layout doesn't move.
 */
const CHIP_CSS = `
:host { all: initial; display: inline-block; position: relative; width: 0; height: 0; vertical-align: top; }
button { all: unset; cursor: pointer; position: absolute; left: 0; bottom: 1px; z-index: 2; display: inline-flex; gap: 2px;
  align-items: center; white-space: nowrap; }
b { font: 700 8.5px/1.3 ui-monospace, "SF Mono", Menlo, Consolas, monospace; letter-spacing: .02em; padding: 0 3px; border-radius: 3px;
  color: var(--t); background: color-mix(in srgb, var(--t) 22%, #0c0d12); border: 1px solid color-mix(in srgb, var(--t) 50%, transparent); }
button:focus-visible { outline: 2px solid var(--c-link); outline-offset: 1px; border-radius: 4px; }
`;

/** The holder a piece of text names: its full address, or a short form only one holder fits. */
export function holderNamed(text: string, holders: ReadonlyMap<string, OverlayBubbleHolder>): string | null {
  const t = text.trim();
  if (FULL.test(t)) return holders.has(t) ? t : null;
  const short = SHORT.exec(t);
  if (!short) return null;
  let found: string | null = null;
  for (const wallet of holders.keys()) {
    if (!wallet.startsWith(short[1]!) || !wallet.endsWith(short[2]!)) continue;
    if (found) return null;
    found = wallet;
  }
  return found;
}

/** The element sits in (or is) a link already marked: looked up the element's own ancestors. */
function inMarkedLink(el: Element, found: ReadonlyMap<Element, string>): boolean {
  for (let a = el.closest("a[href]"); a; a = a.parentElement?.closest("a[href]") ?? null)
    if (found.has(a)) return true;
  return false;
}

/**
 * Where a wallet's tags go: as the first thing inside the element naming it, so they draw above
 * the start of the name; or just before it, when the element clips what overflows it (a name cut
 * with an ellipsis would cut the tags off too).
 */
function clips(el: Element): boolean {
  const s = getComputedStyle(el);
  return [s.overflow, s.overflowX, s.overflowY].some((v) => /hidden|clip|auto|scroll/.test(v));
}

function placed(host: HTMLElement, el: Element): boolean {
  return clips(el) ? host.nextSibling === el : host.parentElement === el && el.firstChild === host;
}

function place(host: HTMLElement, el: Element): void {
  if (clips(el)) el.before(host);
  else el.prepend(host);
}

/** How far apart (in parent steps to a shared ancestor) two elements can be and still be one spot. */
const SPOT_LEVELS = 4;

/** `a` and `b` meet in an ancestor at most SPOT_LEVELS steps above each: one row's wallet cell. */
function sameSpot(a: Element, b: Element): boolean {
  let up: Element | null = a;
  for (let i = 0; up && i <= SPOT_LEVELS; i++, up = up.parentElement) {
    if (!up.contains(b)) continue;
    let steps = 0;
    for (let n: Element | null = b; n && n !== up; n = n.parentElement) steps++;
    return steps <= SPOT_LEVELS;
  }
  return false;
}

/** Whether `el`, later on the page, should carry the spot's chip in place of `than`. */
function better(el: Element, than: Element, named: ReadonlySet<Element>): boolean {
  // A copy of the address in a hidden tooltip names the wallet too: the shown one wins first.
  const shown = el.getClientRects().length > 0;
  if (shown !== than.getClientRects().length > 0) return shown;
  return named.has(el) || !named.has(than);
}

/**
 * One chip per wallet per spot (user report 2026-12-08: a holder's tags showed both left and right
 * of its address). A row often names its wallet twice, an avatar or explorer link before the
 * address and the address itself, and each got a chip. Of the elements naming the same wallet in
 * one spot, a shown one keeps it over a hidden one, then the one showing the address (`named`, so
 * the tags sit over the address), then the last in the page's order.
 */
export function oneChipPerSpot(
  found: Map<Element, string>,
  named: ReadonlySet<Element>,
): Map<Element, string> {
  const byWallet = new Map<string, Element[]>();
  for (const [el, wallet] of found) {
    const list = byWallet.get(wallet);
    if (list) list.push(el);
    else byWallet.set(wallet, [el]);
  }
  const kept = new Map<Element, string>();
  for (const [wallet, els] of byWallet) {
    // Page order, so "the last" is the rightmost on a row.
    els.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    const chosen: Element[] = [];
    for (const el of els) {
      const twin = chosen.findIndex((c) => sameSpot(c, el));
      if (twin < 0) chosen.push(el);
      else if (better(el, chosen[twin]!, named)) chosen[twin] = el;
    }
    for (const el of chosen) kept.set(el, wallet);
  }
  return kept;
}

export class HolderMarks {
  private observer: MutationObserver | null = null;
  private timer: number | undefined;
  private urlTimer: number | undefined;
  private lastScan = 0;
  private mint: string | null = null;
  private map: OverlayBubbleMap | null = null;
  private mapAt = 0;
  private reading = false;
  private holders = new Map<string, OverlayBubbleHolder>();
  /** Each marked element, its chip and the wallet it names. */
  private readonly marks = new Map<Element, { host: HTMLElement; wallet: string; key: string }>();

  constructor(
    private readonly site: Site,
    private prefs: TooltipPrefs,
    private readonly deps: {
      holders(mint: string): Promise<OverlayBubbleMap | null>;
      openMap(): void;
    },
  ) {}

  start(): void {
    this.observer = new MutationObserver((records) => {
      // Our own chips coming and going are no reason to look again.
      if (
        records.every((r) =>
          [...r.addedNodes, ...r.removedNodes].every((n) => n.nodeName === "TRENCH-OVERLAY-HOLDER"),
        )
      )
        return;
      this.schedule();
    });
    // Single-page sites change coin without a reload: the page is watched only while it is a
    // coin's own page with the option on, so a board's ticking numbers cost nothing here.
    this.urlTimer = window.setInterval(() => this.watch(), 1_000);
    this.watch();
  }

  /** Watches the page while the markers apply to it, and stops watching (and clears them) when not. */
  private watching = false;
  private watch(): void {
    const on = this.prefs.holderMarks.enabled && isTokenPage(this.site, location.pathname);
    if (on && !this.watching) {
      // No characterData: the filter above let every text-only batch through as "nothing new", so
      // each price tick on a live coin page woke this for nothing (extension audit 2026-12-17).
      // Text a site rewrites in place is caught within a second by watch() on the timer.
      this.observer?.observe(document.body, { childList: true, subtree: true });
      this.watching = true;
    } else if (!on && this.watching) {
      this.observer?.disconnect();
      this.watching = false;
    }
    // Off a coin's page this clears what was marked and does nothing more.
    if (on || this.mint !== null) this.schedule();
  }

  stop(): void {
    this.observer?.disconnect();
    this.watching = false;
    window.clearInterval(this.urlTimer);
    window.clearTimeout(this.timer);
    this.clear();
  }

  applyPrefs(prefs: TooltipPrefs): void {
    this.prefs = prefs;
    for (const mark of this.marks.values()) mark.key = "";
    this.watch();
  }

  private schedule(): void {
    if (this.timer !== undefined) return;
    const wait = Math.max(0, this.lastScan + SCAN_MS - Date.now());
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      this.lastScan = Date.now();
      this.sync();
    }, wait);
  }

  private clear(): void {
    for (const mark of this.marks.values()) mark.host.remove();
    this.marks.clear();
  }

  private sync(): void {
    const on = this.prefs.holderMarks.enabled && isTokenPage(this.site, location.pathname);
    const mint = on ? pageMint(document, this.site, location.pathname) : null;
    if (mint !== this.mint) {
      this.mint = mint;
      this.map = null;
      this.holders.clear();
      this.mapAt = 0;
      this.clear();
    }
    if (!mint) return;
    // A tab in the background doesn't read the map again; it does once it's shown.
    if (!this.reading && document.visibilityState === "visible" && Date.now() - this.mapAt >= MAP_MS)
      void this.load(mint);
    this.mark();
  }

  private async load(mint: string): Promise<void> {
    this.reading = true;
    const map = await this.deps.holders(mint).catch(() => null);
    this.reading = false;
    // The page moved to another coin while this read was out (chart audit 2026-10-29): its sync
    // skipped the read because this one was out, so the new coin is read now. Stamping mapAt here
    // would hold the new coin's markers back for MAP_MS.
    if (mint !== this.mint) {
      this.schedule();
      return;
    }
    this.mapAt = Date.now();
    this.map = map;
    this.holders = new Map((map?.holders ?? []).map((h) => [h.wallet, h]));
    for (const mark of this.marks.values()) mark.key = "";
    this.mark();
  }

  /** Puts a chip beside each wallet the map knows something of, and takes away stale ones. */
  private mark(): void {
    const seen = new Set<Element>();
    if (this.map && this.holders.size > 0) {
      for (const [el, wallet] of this.findWallets()) {
        const holder = this.holders.get(wallet)!;
        const tags = holderTags(holder, this.map, colorsOf(this.prefs));
        if (tags.length === 0) continue;
        seen.add(el);
        this.chip(el, wallet, holder, tags);
      }
    }
    for (const [el, mark] of this.marks) {
      if (seen.has(el) && el.isConnected) continue;
      mark.host.remove();
      this.marks.delete(el);
    }
  }

  /**
   * The page's elements that name a top holder: links naming one in full, then text naming one,
   * one per spot on the page (oneChipPerSpot).
   */
  private findWallets(): Map<Element, string> {
    const found = new Map<Element, string>();
    const named = new Set<Element>();
    for (const link of document.body.querySelectorAll("a[href]")) {
      if (link.closest("trench-overlay-holder")) continue;
      const wallet = mintsIn(link.getAttribute("href") ?? "").find((w) => this.holders.has(w));
      if (wallet && wallet !== this.mint) found.set(link, wallet);
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      if (text.length < 7 || text.length > 50) continue;
      const wallet = holderNamed(text, this.holders);
      const el = node.parentElement;
      if (!wallet || !el || wallet === this.mint) continue;
      // Inside a link already marked, the link speaks for it.
      if (inMarkedLink(el, found)) continue;
      found.set(el, wallet);
      named.add(el);
    }
    return oneChipPerSpot(found, named);
  }

  private chip(el: Element, wallet: string, holder: OverlayBubbleHolder, tags: HolderTag[]): void {
    const key = `${wallet}|${tags.map((t) => `${t.text}${t.color}`).join(",")}|${holder.pct}`;
    let mark = this.marks.get(el);
    if (mark && mark.key === key && placed(mark.host, el)) return;
    if (!mark) {
      const host = document.createElement("trench-overlay-holder");
      host.attachShadow({ mode: "closed" });
      mark = { host, wallet, key: "" };
      this.marks.set(el, mark);
    }
    if (mark.key !== key) {
      mark.key = key;
      mark.wallet = wallet;
      const fresh = document.createElement("trench-overlay-holder");
      const root = fresh.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      const c = colorsOf(this.prefs);
      style.textContent = `${CHIP_CSS} :host { --c-link: ${c.link}; }`;
      const button = document.createElement("button");
      button.type = "button";
      button.title = [
        `TrenchScanner bubble map: ${holder.pct.toFixed(2)}% of supply`,
        ...tags.map((t) => t.why),
        "Click to open the bubble map",
      ].join("\n");
      for (const tag of tags) {
        const b = document.createElement("b");
        b.textContent = tag.text;
        b.style.setProperty("--t", tag.color);
        button.append(b);
      }
      button.addEventListener("click", (e) => {
        // A chip inside the site's row link would otherwise follow it too.
        e.preventDefault();
        e.stopPropagation();
        this.deps.openMap();
      });
      root.append(style, button);
      mark.host.replaceWith(fresh);
      mark.host = fresh;
    }
    if (!placed(mark.host, el)) place(mark.host, el);
  }
}
