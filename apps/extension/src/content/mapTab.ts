import { trenchUrl } from "../panel/card";
import { colorsOf, type TooltipPrefs } from "../shared/tooltip";
import type { Site } from "../shared/types";
import { findTabStrip, isTokenPage, pageMint } from "./tokenPage";

/**
 * The coin window on a coin's page (user asks 2026-10-25 and 2026-12-08): a window over the page
 * that the reader moves by its title bar and resizes from its edges and corners, with the coin's
 * bubble map, its TrenchScanner card and its tagged top holders (map/page.ts). It opens by itself
 * on each coin's page (Settings → Open it on every coin); closing it keeps it closed for that coin,
 * and a "Bubble map" tab at the end of the site's own tab strip (Trades, Holders, Top Traders…), or
 * a small button in the corner without one, opens it again. Where it sits, its size and whether it
 * is minimized are kept per site in this browser and followed live by the site's other tabs.
 * Minimized (user ask 2026-12-08), it is a softly pulsing square in the bottom-right corner, so
 * it is plain where to click to open it again.
 *
 * Its content is a frame of the extension's own page, so none of its code or reads runs in the
 * site's page: it reads the coin through the key, and only while the window is on. The tab and the
 * window sit in closed shadow roots and are written with DOM calls only.
 */

/** The page is looked over at most this often for the tab's place (holderMarks.ts waits as long). */
const SYNC_MS = 600;
/** The window's smallest size, and how much of its title bar stays on screen however it is moved. */
const MIN_W = 320;
const MIN_H = 220;
const KEEP_VISIBLE = 96;
/** The title bar's height: this much of the window stays reachable however it is moved. */
const BAR_H = 34;

/** Where the window sits and how big it is, in CSS pixels of the viewport. */
export interface WindowGeometry {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Folded to its title bar. */
  folded: boolean;
}

/** The window's place on a first visit: the right side, under the site's own header. */
export function defaultGeometry(viewW: number, viewH: number): WindowGeometry {
  const w = Math.min(460, Math.max(MIN_W, viewW - 32));
  const h = Math.min(640, Math.max(MIN_H, viewH - 120));
  return { x: Math.max(8, viewW - w - 16), y: Math.min(72, Math.max(8, viewH - h - 8)), w, h, folded: false };
}

/** `g` kept on screen: at least its minimum size, no bigger than the window, its title bar reachable. */
export function clampGeometry(g: WindowGeometry, viewW: number, viewH: number): WindowGeometry {
  const w = Math.round(Math.min(Math.max(g.w, MIN_W), Math.max(MIN_W, viewW - 16)));
  const h = Math.round(Math.min(Math.max(g.h, MIN_H), Math.max(MIN_H, viewH - 16)));
  const x = Math.round(Math.min(Math.max(g.x, KEEP_VISIBLE - w), viewW - KEEP_VISIBLE));
  const y = Math.round(Math.min(Math.max(g.y, 0), viewH - BAR_H));
  return { x, y, w, h, folded: g.folded === true };
}

/** A resize grip: which edges it moves. */
type Grip = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const GRIPS: Grip[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

/** `start` dragged by (dx, dy) from the title bar (`grip` null) or a grip, before clamping. */
export function dragged(start: WindowGeometry, grip: Grip | null, dx: number, dy: number): WindowGeometry {
  if (!grip) return { ...start, x: start.x + dx, y: start.y + dy };
  const g = { ...start };
  if (grip.includes("e")) g.w = Math.max(MIN_W, start.w + dx);
  if (grip.includes("s")) g.h = Math.max(MIN_H, start.h + dy);
  if (grip.includes("w")) {
    g.w = Math.max(MIN_W, start.w - dx);
    g.x = start.x + start.w - g.w;
  }
  if (grip.includes("n")) {
    g.h = Math.max(MIN_H, start.h - dy);
    g.y = start.y + start.h - g.h;
  }
  return g;
}

const STORE_KEY = "coinWindow";

/** The minimized window's square, in pixels. */
const DOCK = 52;

/** A stored geometry worth using: every number finite. */
export function savedGeometry(g: Partial<WindowGeometry> | undefined): g is WindowGeometry {
  return !!g && [g.x, g.y, g.w, g.h].every((n) => typeof n === "number" && Number.isFinite(n));
}

const TAB_CSS = `
:host { all: initial; display: inline-flex; align-items: center; flex: none; }
:host(.floating) { position: fixed; right: 16px; bottom: 16px; z-index: 2147482000; }
button { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; padding: 0 8px; height: 28px;
  font: 500 13.5px system-ui, -apple-system, "Segoe UI", sans-serif; color: #9aa0b2; border-radius: 6px; white-space: nowrap; }
:host(.floating.docked) { right: 84px; }
:host(.floating) button { background: #111218; border: 1px solid #2a2d38; height: 32px; padding: 0 12px; box-shadow: 0 8px 24px -8px rgba(0,0,0,.7); }
button:hover, button.on { color: #eef0f6; }
button:focus-visible { outline: 2px solid var(--c-filter); outline-offset: 1px; }
i { width: 7px; height: 7px; border-radius: 50%; background: var(--c-filter); box-shadow: 0 0 6px var(--c-filter); }
`;

const MAP_CSS = `
:host { all: initial; position: fixed; z-index: 2147482000; display: block; color-scheme: dark; }
.shell { position: relative; background: #0b0c10; color: #eef0f6; border: 1px solid #2a2d38; border-radius: 12px; overflow: hidden;
  font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 24px 60px -16px rgba(0,0,0,.85);
  display: flex; flex-direction: column; box-sizing: border-box; height: 100%; }
.top { display: flex; justify-content: space-between; align-items: center; gap: 8px; height: ${BAR_H - 1}px; box-sizing: border-box;
  padding: 0 6px 0 12px; border-bottom: 1px solid #1d1f28; cursor: grab; user-select: none; touch-action: none; flex: none; }
.busy .top { cursor: grabbing; }
.title { font: 500 10.5px/1.6 ui-monospace, Menlo, monospace; letter-spacing: .08em; text-transform: uppercase; color: #8a90a3;
  display: inline-flex; align-items: center; gap: 7px; overflow: hidden; white-space: nowrap; }
.title i { width: 7px; height: 7px; border-radius: 50%; background: var(--c-filter); box-shadow: 0 0 6px var(--c-filter); flex: none; }
.acts { display: flex; align-items: center; gap: 2px; flex: none; }
a { color: var(--c-filter); text-decoration: none; font-size: 12px; padding: 2px 6px; border-radius: 5px; }
a:hover { background: #1b1d25; }
.btn { all: unset; cursor: pointer; color: #8a90a3; font-size: 15px; line-height: 1; padding: 3px 7px; border-radius: 5px; }
.btn:hover { color: #eef0f6; background: #1b1d25; }
.btn:focus-visible, a:focus-visible { outline: 2px solid var(--c-filter); outline-offset: 1px; }
iframe { border: 0; width: 100%; flex: 1; min-height: 0; display: block; background: transparent; }
.dock { display: none; }
/* Minimized, the window is a glowing square in the bottom-right corner: one click opens it again. */
:host(.folded) .shell, :host(.folded) .grip { display: none; }
:host(.folded) .dock { all: unset; box-sizing: border-box; display: grid; place-items: center; width: 100%; height: 100%; cursor: pointer;
  border-radius: 14px; background: radial-gradient(circle at 50% 40%, color-mix(in srgb, var(--c-filter) 22%, #0b0c10), #0b0c10 72%);
  border: 1px solid color-mix(in srgb, var(--c-filter) 65%, transparent); animation: dock-pulse 2.4s ease-in-out infinite;
  transition: transform .15s; }
.dock:hover { transform: scale(1.06); animation-duration: 1.2s; }
.dock:focus-visible { outline: 2px solid var(--c-filter); outline-offset: 3px; }
.dock svg { width: 26px; height: 26px; filter: drop-shadow(0 0 4px var(--c-filter)); }
@keyframes dock-pulse {
  0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--c-filter) 40%, transparent), 0 0 10px -2px color-mix(in srgb, var(--c-filter) 45%, transparent), 0 10px 24px -8px rgba(0,0,0,.8); }
  50% { box-shadow: 0 0 0 5px color-mix(in srgb, var(--c-filter) 0%, transparent), 0 0 22px 2px color-mix(in srgb, var(--c-filter) 60%, transparent), 0 10px 24px -8px rgba(0,0,0,.8); }
}
@media (prefers-reduced-motion: reduce) { :host(.folded) .dock { animation: none; box-shadow: 0 0 16px color-mix(in srgb, var(--c-filter) 50%, transparent); } }
/* While moving or resizing, the frame mustn't take the pointer, or the drag stops at its edge. */
.busy iframe { pointer-events: none; }
/* The grips sit beside the shell, not in it, so its rounded corners don't clip where they're grabbed. */
.grip { position: absolute; z-index: 1; touch-action: none; }
.grip.n, .grip.s { left: 12px; right: 12px; height: 8px; cursor: ns-resize; }
.grip.e, .grip.w { top: 12px; bottom: 12px; width: 8px; cursor: ew-resize; }
.grip.n { top: -4px; } .grip.s { bottom: -4px; } .grip.e { right: -4px; } .grip.w { left: -4px; }
.grip.ne, .grip.nw, .grip.se, .grip.sw { width: 18px; height: 18px; }
.grip.ne { top: -4px; right: -4px; cursor: nesw-resize; } .grip.sw { bottom: -4px; left: -4px; cursor: nesw-resize; }
.grip.nw { top: -4px; left: -4px; cursor: nwse-resize; } .grip.se { bottom: -4px; right: -4px; cursor: nwse-resize; }
.grip.se::after { content: ""; position: absolute; right: 7px; bottom: 7px; width: 8px; height: 8px;
  border-right: 2px solid #4a4f60; border-bottom: 2px solid #4a4f60; border-bottom-right-radius: 3px; transition: border-color .15s; }
.grip.se:hover::after { border-color: var(--c-filter); }
/* A grip shows the edge it moves when the pointer is on it. */
.grip.n::before, .grip.s::before, .grip.e::before, .grip.w::before { content: ""; position: absolute; border-radius: 2px;
  background: var(--c-filter); opacity: 0; transition: opacity .15s; }
.grip.n::before, .grip.s::before { left: 0; right: 0; height: 2px; top: 3px; }
.grip.e::before, .grip.w::before { top: 0; bottom: 0; width: 2px; left: 3px; }
.grip:hover::before, :host(.resizing) .grip::before { opacity: .7; }
:host(.resizing) .shell, :host(.moving) .shell { box-shadow: 0 0 0 1px color-mix(in srgb, var(--c-filter) 55%, transparent), 0 24px 60px -16px rgba(0,0,0,.85); }
`;

export class MapTab {
  private readonly tabHost = document.createElement("trench-overlay-maptab");
  private readonly tabButton = document.createElement("button");
  private readonly tabVars = document.createElement("style");
  private readonly mapHost = document.createElement("trench-overlay-map");
  private readonly mapVars = document.createElement("style");
  private readonly shell = document.createElement("div");
  private readonly frameEl = document.createElement("iframe");
  private readonly siteLink = document.createElement("a");
  private readonly foldButton = document.createElement("button");
  /** The minimized window: a square in the corner that opens it again. */
  private readonly dock = document.createElement("button");
  private observer: MutationObserver | null = null;
  private frame = 0;
  private timer: number | undefined;
  private lastSync = 0;
  private urlTimer: number | undefined;
  private mint: string | null = null;
  /** The coin the frame shows, so a redraw of the page doesn't reload it. */
  private framed: string | null = null;
  private strip: Element | null = null;
  private open = false;
  /** Coins whose window the reader closed: it doesn't open by itself again for them. */
  private readonly dismissed = new Set<string>();
  private geometry: WindowGeometry;
  /** The saved geometry has been read (or there was none): saving before then would overwrite it. */
  private geometryRead = false;

  constructor(
    private readonly site: Site,
    private prefs: TooltipPrefs,
  ) {
    this.geometry = defaultGeometry(window.innerWidth, window.innerHeight);
    const tabRoot = this.tabHost.attachShadow({ mode: "closed" });
    const tabStyle = document.createElement("style");
    tabStyle.textContent = TAB_CSS;
    this.tabButton.type = "button";
    this.tabButton.append(document.createElement("i"), "Bubble map");
    this.tabButton.title = "TrenchScanner's coin window: bubble map, card and tagged holders";
    this.tabButton.addEventListener("click", () => this.toggle());
    tabRoot.append(tabStyle, this.tabVars, this.tabButton);

    const mapRoot = this.mapHost.attachShadow({ mode: "closed" });
    const mapStyle = document.createElement("style");
    mapStyle.textContent = MAP_CSS;
    this.shell.className = "shell";
    const top = document.createElement("div");
    top.className = "top";
    top.title = "Drag to move. Double-click to minimize.";
    const title = document.createElement("span");
    title.className = "title";
    title.append(document.createElement("i"), "TrenchScanner");
    this.siteLink.target = "_blank";
    this.siteLink.rel = "noopener noreferrer";
    this.siteLink.textContent = "Open ↗";
    this.siteLink.title = "Open this coin on TrenchScanner";
    this.frameEl.title = "TrenchScanner coin window";
    const acts = document.createElement("span");
    acts.className = "acts";
    this.foldButton.className = "btn";
    this.foldButton.type = "button";
    this.foldButton.addEventListener("click", () => this.setFolded(!this.geometry.folded));
    const close = document.createElement("button");
    close.className = "btn";
    close.type = "button";
    close.textContent = "×";
    close.title = "Close (stays closed for this coin)";
    close.setAttribute("aria-label", "Close the coin window");
    close.addEventListener("click", () => {
      if (this.mint) this.dismissed.add(this.mint);
      this.setOpen(false);
    });
    acts.append(this.siteLink, this.foldButton, close);
    top.append(title, acts);
    // The buttons and link in the bar are clicked, not dragged.
    for (const control of [this.siteLink, this.foldButton, close])
      control.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.dragFrom(top, null);
    top.addEventListener("dblclick", () => this.setFolded(!this.geometry.folded));
    this.shell.append(top, this.frameEl);
    this.dock.className = "dock";
    this.dock.type = "button";
    this.dock.title = "Open the TrenchScanner coin window";
    this.dock.setAttribute("aria-label", "Open the TrenchScanner coin window");
    // Three bubbles: the bubble map the window holds. Static markup, no page text in it.
    this.dock.innerHTML =
      '<svg viewBox="0 0 26 26" aria-hidden="true"><circle cx="9" cy="15" r="6.5" fill="none" stroke="var(--c-filter)" stroke-width="2"/>' +
      '<circle cx="18.5" cy="8.5" r="4.5" fill="var(--c-filter)" opacity=".85"/><circle cx="19.5" cy="19.5" r="3" fill="none" stroke="var(--c-filter)" stroke-width="1.8"/></svg>';
    this.dock.addEventListener("click", () => this.setFolded(false));
    mapRoot.append(mapStyle, this.mapVars, this.shell, this.dock);
    for (const grip of GRIPS) {
      const handle = document.createElement("div");
      handle.className = `grip ${grip}`;
      this.dragFrom(handle, grip);
      mapRoot.append(handle);
    }
    this.applyColors();
    this.paintFold();
  }

  start(): void {
    this.observer = new MutationObserver(() => this.schedule());
    // Single-page sites change coin without a reload: the page is watched only while it is a
    // coin's own page with the window on, so a board's re-renders cost nothing here.
    this.urlTimer = window.setInterval(() => this.watch(), 1_000);
    void this.readGeometry();
    // Another tab of this site minimizes, opens, moves or resizes the window: this one follows.
    try {
      chrome.storage.onChanged.addListener(this.onStored);
    } catch {
      // No storage events (an extension reloaded under the page): this tab keeps its own.
    }
    this.watch();
  }

  private watching = false;
  private watch(): void {
    const on = this.prefs.mapTab.enabled && isTokenPage(this.site, location.pathname);
    if (on && !this.watching) {
      this.observer?.observe(document.body, { childList: true, subtree: true });
      this.watching = true;
    } else if (!on && this.watching) {
      this.observer?.disconnect();
      this.watching = false;
    }
    if (on || this.mint !== null) this.schedule();
  }

  stop(): void {
    this.observer?.disconnect();
    this.watching = false;
    window.clearTimeout(this.timer);
    window.clearInterval(this.urlTimer);
    cancelAnimationFrame(this.frame);
    this.setOpen(false);
    this.tabHost.remove();
    try {
      chrome.storage.onChanged.removeListener(this.onStored);
    } catch {
      // Nothing was listening.
    }
  }

  applyPrefs(prefs: TooltipPrefs): void {
    this.prefs = prefs;
    this.applyColors();
    this.watch();
  }

  private applyColors(): void {
    const c = colorsOf(this.prefs);
    this.tabVars.textContent = `:host { --c-filter: ${c.filter}; }`;
    this.mapVars.textContent = `:host { --c-filter: ${c.filter}; }`;
  }

  /**
   * At most once every SYNC_MS, however often the page re-renders: a coin's page with a live
   * trades list re-renders many times a second, and each look reads the whole page's text.
   */
  private schedule(): void {
    if (this.frame || this.timer !== undefined) return;
    const wait = this.lastSync + SYNC_MS - Date.now();
    if (wait > 0) {
      this.timer = window.setTimeout(() => {
        this.timer = undefined;
        this.schedule();
      }, wait);
      return;
    }
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.lastSync = Date.now();
      this.sync();
    });
  }

  /** Puts the tab where it belongs, opens the window on a new coin, or takes both away off a coin's page. */
  private sync(): void {
    const onPage = this.prefs.mapTab.enabled && isTokenPage(this.site, location.pathname);
    // Axiom and Terminal name the coin only in the page's links, which are gone for a moment while
    // the site draws the next coin's page. On a coin's page the last coin stands until another is
    // found, and only leaving the coin pages closes the window (chart audit 2026-10-29: one empty
    // look mid-navigation closed it).
    const mint = onPage ? (pageMint(document, this.site, location.pathname) ?? this.mint) : null;
    if (mint !== this.mint) {
      this.mint = mint;
      if (this.open) this.load();
      // A new coin opens the window by itself, unless the reader closed it on this coin.
      else if (mint && this.prefs.mapTab.autoOpen && !this.dismissed.has(mint)) this.setOpen(true);
    }
    if (!mint) {
      this.setOpen(false);
      this.tabHost.remove();
      return;
    }
    // The strip found last time is kept while it is still on the page and still holds the tab.
    if (!this.strip?.isConnected || (this.tabHost.parentElement && this.tabHost.parentElement !== this.strip))
      this.strip = findTabStrip(document);
    if (this.strip) {
      this.tabHost.classList.remove("floating");
      if (this.tabHost.parentElement !== this.strip) this.strip.append(this.tabHost);
    } else {
      this.tabHost.classList.add("floating");
      if (this.tabHost.parentElement !== document.documentElement)
        document.documentElement.append(this.tabHost);
    }
  }

  /** Opens the window, if this page has the tab (a holder marker's click), unfolded. */
  show(): void {
    if (!this.mint) return;
    this.dismissed.delete(this.mint);
    if (!this.open) this.setOpen(true);
    if (this.geometry.folded) this.setFolded(false);
  }

  private toggle(): void {
    // The tab of a minimized window opens it again rather than closing it.
    if (this.open && this.geometry.folded) {
      this.setFolded(false);
      return;
    }
    if (this.open && this.mint) this.dismissed.add(this.mint);
    else if (this.mint) this.dismissed.delete(this.mint);
    this.setOpen(!this.open);
  }

  private setOpen(open: boolean): void {
    if (open === this.open && (open ? this.mapHost.isConnected : !this.mapHost.isConnected)) return;
    this.open = open;
    this.tabButton.classList.toggle("on", open);
    this.tabHost.classList.toggle("docked", open && this.geometry.folded);
    if (!open) {
      this.mapHost.remove();
      // The closed window stops reading: its frame is emptied.
      this.frameEl.removeAttribute("src");
      this.framed = null;
      window.removeEventListener("resize", this.onResize);
      return;
    }
    document.documentElement.append(this.mapHost);
    window.addEventListener("resize", this.onResize);
    this.place();
    this.load();
  }

  private readonly onResize = () => this.place();

  private setFolded(folded: boolean): void {
    this.geometry = { ...this.geometry, folded };
    this.paintFold();
    this.place();
    this.saveGeometry();
  }

  private paintFold(): void {
    const folded = this.geometry.folded;
    this.mapHost.classList.toggle("folded", folded);
    this.tabHost.classList.toggle("docked", folded && this.open);
    this.foldButton.textContent = "–";
    this.foldButton.title = "Minimize to the corner";
    this.foldButton.setAttribute("aria-label", "Minimize the coin window");
    // Minimized, the frame is emptied like a closed window's, so it stops reading the coin and its
    // map; opened again, it loads afresh (audit 2026-12-08: every minimized tab kept polling).
    if (folded) {
      this.frameEl.removeAttribute("src");
      this.framed = null;
    } else if (this.open) this.load();
  }

  /** Draws the window at its geometry, kept on screen. */
  private place(): void {
    this.geometry = clampGeometry(this.geometry, window.innerWidth, window.innerHeight);
    const g = this.geometry;
    // Minimized, it sits in the corner whatever its saved place, which it opens back to.
    Object.assign(
      this.mapHost.style,
      g.folded
        ? { left: "", top: "", right: "16px", bottom: "16px", width: `${DOCK}px`, height: `${DOCK}px` }
        : { left: `${g.x}px`, top: `${g.y}px`, right: "", bottom: "", width: `${g.w}px`, height: `${g.h}px` },
    );
  }

  /** Moves the window from the title bar (`grip` null) or resizes it from a grip, with the pointer. */
  private dragFrom(handle: HTMLElement, grip: Grip | null): void {
    handle.addEventListener("pointerdown", (down) => {
      if (down.button !== 0 || (grip && this.geometry.folded)) return;
      down.preventDefault();
      const start = this.geometry;
      handle.setPointerCapture?.(down.pointerId);
      this.shell.classList.add("busy");
      this.mapHost.classList.add(grip ? "resizing" : "moving");
      const move = (e: PointerEvent) => {
        this.geometry = dragged(start, grip, e.clientX - down.clientX, e.clientY - down.clientY);
        this.place();
      };
      const end = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", end);
        handle.removeEventListener("pointercancel", end);
        this.shell.classList.remove("busy");
        this.mapHost.classList.remove("resizing", "moving");
        this.saveGeometry();
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", end);
      handle.addEventListener("pointercancel", end);
    });
  }

  private readonly onStored = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== "local" || !(STORE_KEY in changes)) return;
    const saved = (changes[STORE_KEY]?.newValue as Partial<Record<Site, WindowGeometry>> | undefined)?.[
      this.site
    ];
    if (!savedGeometry(saved)) return;
    const next = clampGeometry(saved, window.innerWidth, window.innerHeight);
    const now = this.geometry;
    if (
      next.x === now.x &&
      next.y === now.y &&
      next.w === now.w &&
      next.h === now.h &&
      next.folded === now.folded
    )
      return;
    this.geometry = next;
    this.geometryRead = true;
    this.paintFold();
    if (this.open) this.place();
  };

  /** This site's saved geometry, if any: the window opens where the reader left it. */
  private async readGeometry(): Promise<void> {
    try {
      const got = (await chrome.storage.local.get(STORE_KEY)) as {
        coinWindow?: Partial<Record<Site, WindowGeometry>>;
      };
      const saved = got.coinWindow?.[this.site];
      if (savedGeometry(saved)) {
        this.geometry = clampGeometry(saved, window.innerWidth, window.innerHeight);
        this.paintFold();
        if (this.open) this.place();
      }
    } catch {
      // No storage (an extension reloaded under the page): the default place stands.
    }
    this.geometryRead = true;
  }

  private saveGeometry(): void {
    if (!this.geometryRead) return;
    const geometry = this.geometry;
    void (async () => {
      try {
        const got = (await chrome.storage.local.get(STORE_KEY)) as {
          coinWindow?: Partial<Record<Site, WindowGeometry>>;
        };
        await chrome.storage.local.set({ [STORE_KEY]: { ...got.coinWindow, [this.site]: geometry } });
      } catch {
        // Not kept this time; the window still sits where it was put.
      }
    })();
  }

  /** Points the frame at the open coin, unless it shows it already. */
  private load(): void {
    const mint = this.mint;
    if (!mint || mint === this.framed || this.geometry.folded) return;
    this.framed = mint;
    this.siteLink.href = trenchUrl(mint);
    this.frameEl.src = chrome.runtime.getURL(`map.html?mint=${encodeURIComponent(mint)}&in=page`);
  }
}
