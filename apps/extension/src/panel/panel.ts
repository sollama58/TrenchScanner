import { FLAG_IDS, FLAG_LABELS } from "../shared/settings";
import {
  SITES,
  type BuddyRead,
  type ChanceAnswer,
  type OpenAs,
  PANEL_TABS,
  type PanelTab,
  type ChanceCoin,
  type OverlayToken,
  type CoinAnswer,
  type FeedAnswer,
  type BuddyAnswer,
  type OverlayMiniMap,
  type OverlaySettings,
  type PanelRequest,
  type Status,
} from "../shared/types";
import {
  cleanTooltip,
  COLOR_KEYS,
  COLOR_LABELS,
  colorsOf,
  DEFAULT_COLORS,
  DEFAULT_TOOLTIP,
  EFFECT_LABELS,
  lineOn,
  RING_EFFECTS,
  type RingEffect,
  signalLook,
  type SafetyMode,
  type SignalKey,
  type SignalStyle,
  partOn,
  pillLabel,
  tipLabel,
  type ListPrefs,
  type PillPart,
  toastPartOn,
  type TipLine,
  type ToastPrefs,
  type TooltipPrefs,
  LIMIT_IDS,
  type LimitMode,
  MAX_BUDDY_WALLETS,
  RUN_LEVELS,
  snoozed,
  CHANCE_LEVELS,
  CHANCE_WINDOWS,
} from "../shared/tooltip";
import { isMintAddress } from "../shared/mint";
import { walletFromPaste } from "../shared/walletPaste";
import { verdictFor } from "../shared/verdict";
import { siteMapNode } from "../map/siteMap";
import { condense, miniMapBox } from "./miniMap";
import { MOVER_SPANS, topMovers, type MoverSpan } from "../shared/chance";
import { usdShort } from "../shared/format";
import { BOARD_COLUMNS, type BoardColumn } from "../content/columns";
import { buddyCard, shortWallet, summaryBlock } from "./buddy";
import { scorecard, SITE_NAMES, tokenCard } from "./card";
import { coinFrom, holderList } from "./coin";
import { panelAlerts } from "../shared/alerts";

/**
 * The side panel: your latest alerts, each with its flags and the AI's verdict, and links to open
 * the token on Axiom, Terminal or GMGN. Connect with a key from TrenchScanner Settings. It never
 * touches the sites: a link is the only thing that leads there. Built with DOM calls only;
 * nothing here is parsed as HTML.
 */
/**
 * Settings opened to connect this browser: the page scrolls to Browser extension, finds this
 * extension by the ID given here (apps/web/src/extensionBridge.ts) and offers one click.
 */
function connectUrl(): string {
  return `https://trenchscanner.app/?connect=extension&ext=${encodeURIComponent(chrome.runtime.id)}#settings`;
}
/** How often the open panel re-reads the list. Hidden panels don't poll. */
const POLL_MS = 5_000;
/** How often Trade Buddy's coins are re-read while it shows (the API reuses an answer for 8 s). */
const BUDDY_POLL_MS = 5_000;

const app = document.getElementById("app")!;
const account = document.getElementById("account")!;

/**
 * This page is the panel's own window (sw.ts openPopout, user ask 2026-12-16), not the side panel.
 * Both are the same page; the header's button swaps one for the other.
 */
const params = new URLSearchParams(location.search);
const popout = params.has("popout");
document.body.classList.toggle("popout", popout);
/**
 * One tab alone in its own window (user ask 2026-12-17): no tab bar, the tab's name as a banner
 * in its own colour, and the page title naming it, so its window is told apart in the taskbar.
 */
const solo: PanelTab | null = PANEL_TABS.find((t) => t === params.get("tab")) ?? null;
const TAB_NAMES: Record<PanelTab, string> = {
  alerts: "Alerts",
  chance: "Second Chance",
  buddy: "Trade Buddy",
  coin: "Look up",
  settings: "Settings",
};
if (solo) {
  document.body.classList.add("solo");
  document.body.dataset.tab = solo;
  document.title = `${TAB_NAMES[solo]} · Trench Overlay`;
}
let openAs: OpenAs = popout ? "popout" : "sidebar";
/**
 * The browser window to dock into: the last focused normal one, read ahead of the click, because
 * the side panel opens only while the click still counts as one and an await would spend it.
 */
let dockWindow: number | undefined;
function readDockWindow(): void {
  void chrome.windows
    .getLastFocused({ windowTypes: ["normal"] })
    .then((w) => (dockWindow = w.id))
    .catch(() => undefined);
}
if (popout) {
  readDockWindow();
  chrome.windows.onFocusChanged.addListener(readDockWindow);
}

let view: PanelTab = solo ?? "alerts";
/** Second Chance's list (user ask 2026-12-16), read while its tab shows. */
let chanceList: ChanceAnswer | null = null;
/** The lookup's coin and its answer (null while it is read). */
let coin: { mint: string; answer: CoinAnswer | null } | null = null;
let status: Status | null = null;
let feed: FeedAnswer | null = null;
let buddy: BuddyRead | null = null;
let buddyReadAt = 0;
/** What the rings' tooltip shows, kept in this browser (shared/tooltip.ts). */
let tipPrefs: TooltipPrefs = DEFAULT_TOOLTIP;
let pollTimer: number | undefined;
/** Mints already shown, so a new alert can be marked as new. */
let seen: Set<string> | null = null;
/** Cards whose "Why the AI said so" is open: the list redraws every poll and keeps them open. */
const openWhy = new Set<string>();
/** Alerts whose bubble map is open (a click on the card opens it). */
const openMaps = new Set<string>();
/** Trade Buddy coins whose trade box is open (collapsed by default). */
const openTrades = new Set<string>();
/**
 * The cards' condensed bubble maps (user pick 2026-12-16; on every tab, user ask 2026-12-17), by
 * mint: null for a coin with no map. Asked of the worker after each draw of Alerts, Second Chance
 * and Trade Buddy for the coins listed; it keeps each a minute, so most asks never reach the API.
 * A coin not here yet draws "Reading the map…". The lookup condenses the full map it already has.
 */
const minis = new Map<string, OverlayMiniMap | null>();
/** The most coins a mini-map ask names: the newest listed (the API takes 20). */
const MINI_COINS = 20;
let minisAsking = false;

async function loadMinis(mints: string[]): Promise<void> {
  if (minisAsking || mints.length === 0) return;
  minisAsking = true;
  try {
    const got = await send<Record<string, OverlayMiniMap | null> | null>({ type: "minimaps", mints });
    let changed = false;
    for (const [mint, map] of Object.entries(got ?? {})) {
      if (minis.has(mint) && JSON.stringify(minis.get(mint)) === JSON.stringify(map)) continue;
      minis.set(mint, map);
      changed = true;
    }
    // Only the listed coins are kept.
    for (const mint of minis.keys()) if (!mints.includes(mint)) minis.delete(mint);
    if (changed && (view === "alerts" || view === "chance" || view === "buddy")) draw();
  } finally {
    minisAsking = false;
  }
}

/**
 * Each coin's map, kept across redraws: the lists are rebuilt every poll, and the same node is put
 * back in the new card, so a map doesn't flicker or lose its place. The map is the site's own
 * (map/siteMap.ts), which follows the coin live by itself.
 */
const maps = new Map<string, { node: HTMLElement; stop: () => void }>();

function mapSlot(mint: string): HTMLElement {
  let entry = maps.get(mint);
  if (!entry) {
    entry = siteMapNode(mint);
    maps.set(mint, entry);
  }
  return entry.node;
}

/** Drops the maps no longer shown, so a closed one stops reading and starts fresh when opened again. */
function pruneMaps(shown: ReadonlySet<string>): void {
  for (const [mint, entry] of maps) {
    if (shown.has(mint)) continue;
    entry.stop();
    maps.delete(mint);
  }
}

/**
 * The card's condensed map, shown by default (user ask 2026-12-17), and its Expand switch to the
 * site's full live map, which takes the condensed map's place while open. Both sit under the card's
 * top; a card with none puts them first. `mini` is the condensed map (undefined while it is read).
 */
function withMap(
  card: HTMLElement,
  mint: string,
  isOpen: () => boolean,
  setOpen: (on: boolean) => void,
  settings: OverlaySettings,
  mini: OverlayMiniMap | null | undefined = minis.has(mint) ? minis.get(mint) : undefined,
): void {
  const toggleMap = el("button", {
    type: "button",
    className: `map-toggle${isOpen() ? " on" : ""}`,
    textContent: isOpen() ? "Condensed map ▴" : "⤢ Expand full bubble map",
  });
  toggleMap.setAttribute("aria-expanded", String(isOpen()));
  const flip = () => {
    setOpen(!isOpen());
    draw();
  };
  toggleMap.addEventListener("click", (e) => {
    e.stopPropagation();
    flip();
  });
  card.append(toggleMap);
  // A click anywhere on the card that isn't a link, a button or a map expands it too.
  card.classList.add("clickable");
  card.addEventListener("click", (e) => {
    const target = e.target as Element | null;
    if (target?.closest("a, button, summary, details, input, .site-map")) return;
    flip();
  });
  const shown = isOpen() ? mapSlot(mint) : miniMapBox(mini, settings);
  const top = card.querySelector(":scope > .hero");
  if (top) top.after(shown);
  else card.prepend(shown);
}

function send<T>(request: PanelRequest): Promise<T> {
  return chrome.runtime.sendMessage(request) as Promise<T>;
}

/** An element with plain properties (textContent, type, checked…) and children. Never innerHTML. */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, string | boolean> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

function section(title: string, ...children: Node[]): HTMLElement {
  return el("section", {}, el("h2", { textContent: title }), ...children);
}

function toggle(
  label: string,
  sub: string | null,
  checked: boolean,
  accent: string,
  onChange: (on: boolean) => void,
): HTMLElement {
  const input = el("input", { type: "checkbox", className: "switch", checked });
  input.style.setProperty("--accent", accent);
  input.setAttribute("aria-label", label);
  input.addEventListener("change", () => onChange(input.checked));
  const text = el("div", {}, label);
  if (sub) text.append(el("div", { className: "sub", textContent: sub }));
  return el("label", { className: "opt" }, text, input);
}

function connectButton(label = "Connect with TrenchScanner"): HTMLAnchorElement {
  return el("a", {
    href: connectUrl(),
    target: "_blank",
    rel: "noopener noreferrer",
    className: "button primary",
    textContent: label,
  });
}

function renderDisconnected(): void {
  account.textContent = "Not connected";
  account.className = "account";
  const signIn = connectButton();
  app.replaceChildren(
    section(
      "Connect your account",
      el("p", {}, "Lists the tokens your filters and models alert on, with their flags, beside any page."),
      signIn,
      el(
        "p",
        { className: "note" },
        "Opens TrenchScanner Settings at Browser extension, where one click connects this browser. This panel updates by itself. The key it gets reads your alerts and stats, coins' bubble maps, and your wallet's own trades for Trade Buddy. It can't trade or move funds.",
      ),
    ),
  );
}

function tabs(): HTMLElement {
  const make = (id: typeof view, label: string) => {
    const button = el("button", { className: `tab${view === id ? " on" : ""}`, textContent: label });
    button.setAttribute("aria-pressed", String(view === id));
    button.addEventListener("click", () => {
      view = id;
      draw();
      // Trade Buddy reads at once rather than on the next tick, unless a read just went out.
      if (id === "buddy" && Date.now() - buddyReadAt >= 2_000) {
        buddyReadAt = 0;
        void poll();
      }
      if (id === "chance") void poll();
    });
    return button;
  };
  if (solo)
    return el(
      "div",
      { className: "solo-bar" },
      el("span", { className: "pip" }),
      el("span", { className: "name", textContent: TAB_NAMES[solo] }),
    );
  // Pops the tab showing out into a window of its own; the panel stays as it is.
  const out = el("button", {
    type: "button",
    className: "tab-out",
    title: `Open ${TAB_NAMES[view]} in its own window`,
    textContent: "↗",
  });
  out.setAttribute("aria-label", `Open ${TAB_NAMES[view]} in its own window`);
  out.addEventListener("click", () => void send({ type: "popout", tab: view }));
  return el("nav", { className: "tabs" }, ...PANEL_TABS.map((id) => make(id, TAB_NAMES[id])), out);
}

function alertsView(saved: OverlaySettings): HTMLElement[] {
  // Without the AI reviewer's verdicts (admins only) "only when the AI says buy" would hide every call.
  const settings = status?.aiReviews ? saved : { ...saved, rings: { ...saved.rings, aiBuyOnly: false } };
  const parts: HTMLElement[] = [];
  if (status?.problem === "refused" || feed?.problem === "refused") {
    parts.push(
      section(
        "Key refused",
        el("p", {
          className: "error",
          textContent:
            "TrenchScanner no longer takes this browser's key. Signing out of TrenchScanner disconnects the extension, and so does revoking its key or a subscription ending. An admin account's key also lasts only 7 days.",
        }),
        connectButton("Connect again"),
      ),
    );
  } else if (feed?.problem === "offline") {
    parts.push(el("p", { className: "status warn", textContent: "Can't reach TrenchScanner. Retrying…" }));
  }
  // Every way out prunes the maps (chart audit 2026-10-29): a map no longer drawn otherwise kept
  // following its coin behind the panel.
  if (!feed) {
    pruneMaps(new Set());
    parts.push(el("p", { className: "status", textContent: "Loading your alerts…" }));
    return parts;
  }
  const now = Date.now();
  const listed = panelAlerts(feed.tokens, settings, tipPrefs.panel);
  // Snoozed coins sit out until they wake (user ask 2026-10-27); Settings can wake them early.
  const shown = listed.filter(({ token }) => !snoozed(tipPrefs, token.mint, now));
  const score = scorecard(listed.map(({ token }) => token));
  if (score) parts.push(score);
  if (shown.length === 0) {
    pruneMaps(new Set());
    parts.push(
      el("p", {
        className: "status",
        textContent: "No alerts in the last 6 hours. New ones from your filters and models appear here.",
      }),
    );
    return parts;
  }
  const list = el("div", { className: "list" });
  for (const { token, verdict } of shown) {
    const card = tokenCard(token, verdict, settings, now, undefined, snoozeCoin);
    paintSignal(card, verdict);
    const why = card.querySelector("details");
    if (why) {
      why.open = openWhy.has(token.mint);
      why.addEventListener("toggle", () => (why.open ? openWhy.add(token.mint) : openWhy.delete(token.mint)));
    }
    if (seen && !seen.has(token.mint)) card.classList.add("new");
    if (verdict.risky && settings.rings.riskRing) card.classList.add("risky");
    withMap(
      card,
      token.mint,
      () => openMaps.has(token.mint),
      (on) => (on ? openMaps.add(token.mint) : openMaps.delete(token.mint)),
      settings,
    );
    list.append(card);
  }
  pruneMaps(new Set(shown.map(({ token }) => token.mint).filter((m) => openMaps.has(m))));
  void loadMinis(shown.slice(0, MINI_COINS).map(({ token }) => token.mint));
  seen = new Set(feed.tokens.map((t) => t.mint));
  // Shown means read: the toolbar icon's count of unread alerts clears.
  if (document.visibilityState === "visible")
    void send({ type: "alertsSeen", mints: shown.map(({ token }) => token.mint) });
  parts.push(list);
  return parts;
}

/** Snoozes a coin from its card: the worker saves it, and every page and this panel redraw. */
function snoozeCoin(mint: string, minutes: number): void {
  const until = Date.now() + minutes * 60_000;
  tipPrefs = { ...tipPrefs, snoozed: { ...tipPrefs.snoozed, [mint]: until } };
  draw();
  void send({ type: "snooze", mint, minutes });
}

/** A card wears its model's or filter's own colour, where the reader picked one (Settings). */
function paintSignal(card: HTMLElement, verdict: { modelId: string | null; filterId: string | null }): void {
  const { colors } = signalLook(tipPrefs, verdict.modelId, verdict.filterId);
  card.style.setProperty("--model", colors.model);
  card.style.setProperty("--filter", colors.filter);
}

/**
 * Look up (user ask 2026-10-25): any coin by its address or a link to it, with its card, bubble
 * map and top holders tagged as the holder markers tag them. Redrawn only by its own reads, so
 * the address box keeps its text and focus.
 */
function coinView(settings: OverlaySettings): HTMLElement[] {
  const input = el("input", {
    type: "text",
    placeholder: "Paste a coin address or a link to one",
    value: coin?.mint ?? "",
    spellcheck: false,
  });
  input.setAttribute("aria-label", "Coin address");
  const go = el("button", { type: "submit", className: "button primary", textContent: "Look up" });
  const form = el("form", { className: "lookup" }, input, go);
  const parts: HTMLElement[] = [form];
  const problem = el("p", { className: "status warn" });
  problem.hidden = true;
  parts.push(problem);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const known = [
      ...(feed?.tokens ?? []).map((t) => t.mint),
      ...(chanceList?.coins ?? []).map((c) => c.mint),
      ...(buddy?.buddy?.coins ?? []).map((c) => c.mint),
      ...(coin ? [coin.mint] : []),
    ];
    const found = coinFrom(input.value, known);
    if (!found || "pool" in found) {
      problem.textContent = found
        ? "That link names the coin's pool, not the coin. Paste its contract address, or use Look up on the coin's page."
        : "That isn't a Solana coin address.";
      problem.hidden = false;
      return;
    }
    void lookUp(found.mint);
  });
  if (!coin) {
    pruneMaps(new Set());
    parts.push(
      el("p", {
        className: "status",
        textContent:
          "Any coin, alerted or not: its card, safety screen, bubble map and top holders, with TrenchScanner's cluster, sniper, fresh-wallet and dev tags.",
      }),
    );
    return parts;
  }
  pruneMaps(new Set(openMaps.has(coin.mint) ? [coin.mint] : []));
  const answer = coin.answer;
  if (!answer) {
    parts.push(el("p", { className: "status", textContent: "Reading the coin…" }));
    return parts;
  }
  if (answer.problem === "refused")
    parts.push(
      el("p", {
        className: "status warn",
        textContent: "TrenchScanner turned this browser's key away. Connect again from Settings.",
      }),
    );
  if (answer.problem === "offline")
    parts.push(el("p", { className: "status warn", textContent: "Can't reach TrenchScanner. Try again." }));
  const list = el("div", { className: "list" });
  // The condensed map from the full one the lookup read, under the card, or in a card of its own.
  const { mint } = coin;
  const mapCard = (card: HTMLElement) =>
    withMap(
      card,
      mint,
      () => openMaps.has(mint),
      (on) => (on ? openMaps.add(mint) : openMaps.delete(mint)),
      settings,
      answer.map ? condense(answer.map) : null,
    );
  if (answer.token) {
    const verdict = verdictFor(answer.token, settings);
    const card = tokenCard(answer.token, verdict, settings);
    paintSignal(card, verdict);
    mapCard(card);
    list.append(card);
  } else {
    const card = el("article", { className: "card" });
    mapCard(card);
    list.append(
      card,
      el("p", {
        className: "note",
        // The API answers no card for a coin the reader doesn't open free (audit 2026-10-27, EX-5):
        // one the scanner doesn't track, that they never traded or looked up on the site.
        textContent:
          "No card for this coin: TrenchScanner hasn't stored it yet, or it isn't on the feed and opens only with a lookup on TrenchScanner.",
      }),
    );
  }
  if (answer.map && answer.map.holders.length > 0)
    list.append(section("Top holders", holderList(answer.map, colorsOf(tipPrefs))));
  parts.push(list);
  return parts;
}

async function lookUp(mint: string): Promise<void> {
  coin = { mint, answer: null };
  draw();
  const answer = await send<CoinAnswer>({ type: "coin", mint });
  if (coin?.mint !== mint) return;
  coin = { mint, answer: answer ?? { token: null, map: null, problem: "offline" } };
  if (view === "coin") draw();
}

/** The top movers' span, kept in this browser (user ask 2026-12-17: 10 minutes by default). */
const MOVER_KEY = "chanceMoverSpan";
function moverSpan(): MoverSpan {
  const saved = Number(localStorage.getItem(MOVER_KEY));
  return (MOVER_SPANS as readonly number[]).includes(saved) ? (saved as MoverSpan) : 10;
}
const spanLabel = (m: number) => (m < 60 ? `${m}m` : `${m / 60}h`);

/**
 * Second Chance's header (user ask 2026-12-17): the five followed coins that moved most over 5, 10,
 * 30 or 60 minutes (shared/chance.ts topMovers), each a jump to its card, over one line on what is
 * followed. Kept small so the cards start high.
 */
function moversHead(note: string): HTMLElement {
  const span = moverSpan();
  const spans = el("div", { className: "ct-spans" });
  for (const m of MOVER_SPANS) {
    const b = el("button", {
      type: "button",
      className: `ct-span${m === span ? " on" : ""}`,
      textContent: spanLabel(m),
    });
    b.setAttribute("aria-pressed", String(m === span));
    b.addEventListener("click", () => {
      localStorage.setItem(MOVER_KEY, String(m));
      draw();
    });
    spans.append(b);
  }
  const head = el(
    "div",
    { className: "ct-head" },
    el("span", { className: "ct-title", textContent: "Top movers" }),
    spans,
  );
  const movers = topMovers(chanceList?.coins ?? [], span, Date.now());
  const list = el("ol", { className: "movers" });
  for (const { coin, move } of movers) {
    const symbol = coin.token?.symbol ?? `${coin.mint.slice(0, 4)}…`;
    const pct = Math.round(move * 100);
    const row = el(
      "button",
      { type: "button", className: `mover ${move >= 0 ? "up" : "down"}`, title: `Jump to ${symbol}'s card` },
      el("span", { className: "sym", textContent: symbol }),
      el("span", { className: "mc", textContent: coin.nowMcapUsd === null ? "" : usdShort(coin.nowMcapUsd) }),
      el("b", { textContent: `${pct >= 0 ? "+" : ""}${pct}%` }),
    );
    row.addEventListener("click", () =>
      document
        .querySelector(`.card[data-mint="${CSS.escape(coin.mint)}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
    list.append(el("li", {}, row));
  }
  const body =
    movers.length > 0
      ? list
      : el("p", {
          className: "ct-empty",
          textContent: `Moves over ${spanLabel(span)} show once the coins you opened have been read for a minute or two.`,
        });
  return el(
    "div",
    { className: "chance-top" },
    head,
    body,
    el("p", { className: "ct-note", textContent: note }),
  );
}

const windowLabel = (minutes: number) => (minutes < 60 ? `${minutes} minutes` : `${minutes / 60} h`);

/** The words for the levels Second Chance alerts at: "2x, 4x and 10x". */
function levelsLabel(): string {
  const on = CHANCE_LEVELS.filter((l) => tipPrefs.chance.levels[l]).map((l) => `${l}x`);
  if (on.length === 0) return "no multiple";
  return on.length === 1 ? on[0]! : `${on.slice(0, -1).join(", ")} and ${on[on.length - 1]}`;
}

/** A followed coin's card data before TrenchScanner has read it: its address alone. */
function bareCoin(coin: ChanceCoin): OverlayToken {
  return {
    mint: coin.mint,
    symbol: null,
    name: null,
    image: null,
    liveMcapUsd: null,
    stats: null,
    modelCalls: [],
    filterMatches: [],
    ai: null,
  };
}

/**
 * Second Chance (user ask 2026-12-16): the coins the reader opened on Axiom, Terminal or GMGN in
 * the window they picked, each as its card measured from its market cap at the first look, with
 * a button to stop following it. The worker reads them and sends the alerts (sw.ts).
 */
function chanceView(settings: OverlaySettings): HTMLElement[] {
  const prefs = tipPrefs.chance;
  pruneMaps(new Set([...openMaps].filter((m) => chanceList?.coins.some((c) => c.mint === m))));
  if (!prefs.enabled) {
    const on = el("button", {
      type: "button",
      className: "button primary",
      textContent: "Turn Second Chance on",
    });
    on.addEventListener("click", () => {
      tipPrefs = { ...tipPrefs, chance: { ...prefs, enabled: true } };
      void send({ type: "saveTooltip", prefs: tipPrefs });
      draw();
    });
    return [
      section(
        "Second Chance",
        el("p", {
          textContent:
            "Follows the coins you open on Axiom, Terminal and GMGN, and tells you when one you passed on moves: a toast on the page and a notification.",
        }),
        on,
      ),
    ];
  }
  const parts: HTMLElement[] = [
    moversHead(
      `Opened in the last ${windowLabel(prefs.windowMinutes)}, from your first look · alerts at ${levelsLabel()}${prefs.dropPct > 0 ? `, -${prefs.dropPct}%` : ""}`,
    ),
  ];
  if (chanceList?.problem === "offline")
    parts.push(el("p", { className: "status warn", textContent: "Can't reach TrenchScanner. Retrying…" }));
  if (!chanceList) {
    parts.push(el("p", { className: "status", textContent: "Reading the coins you viewed…" }));
    return parts;
  }
  if (chanceList.coins.length === 0) {
    parts.push(
      el("p", {
        className: "status",
        textContent:
          "Nothing yet. Open a coin's page on Axiom, Terminal or GMGN and it is followed here, from its market cap when you looked.",
      }),
    );
    return parts;
  }
  const now = Date.now();
  const list = el("div", { className: "list" });
  for (const coin of chanceList.coins) {
    const token = coin.token ?? bareCoin(coin);
    const verdict = verdictFor(token, settings);
    const card = tokenCard(token, verdict, settings, now, {
      label: "Viewed at",
      caption: `On ${SITE_NAMES[coin.site]}`,
      mcapUsd: coin.baseMcapUsd,
      nowMcapUsd: coin.nowMcapUsd,
      at: new Date(coin.firstAt).toISOString(),
      centred: true,
    });
    card.classList.add("chance", "compact");
    card.dataset.mint = coin.mint;
    if (coin.hit > 0) card.classList.add("hit");
    if (coin.untracked)
      card.querySelector(".hero")?.after(
        el("p", {
          className: "note",
          textContent: "TrenchScanner doesn't track this coin, so it can't be followed.",
        }),
      );
    const forget = el("button", { type: "button", className: "ca", textContent: "Stop following" });
    forget.addEventListener("click", () => {
      if (chanceList)
        chanceList = { ...chanceList, coins: chanceList.coins.filter((c) => c.mint !== coin.mint) };
      draw();
      void send({ type: "chanceForget", mint: coin.mint });
    });
    card.querySelector(".foot .end")?.prepend(forget);
    withMap(
      card,
      coin.mint,
      () => openMaps.has(coin.mint),
      (on) => (on ? openMaps.add(coin.mint) : openMaps.delete(coin.mint)),
      settings,
    );
    list.append(card);
  }
  pruneMaps(new Set(chanceList.coins.map((c) => c.mint).filter((m) => openMaps.has(m))));
  void loadMinis(chanceList.coins.slice(0, MINI_COINS).map((c) => c.mint));
  parts.push(list);
  return parts;
}

function chanceSection(): HTMLElement {
  const put = (change: Partial<TooltipPrefs["chance"]>) => {
    tipPrefs = { ...tipPrefs, chance: { ...tipPrefs.chance, ...change } };
    void send({ type: "saveTooltip", prefs: tipPrefs });
  };
  const levels = el(
    "div",
    { className: "sites levels" },
    ...CHANCE_LEVELS.map((level) => {
      const box = el("input", { type: "checkbox", checked: tipPrefs.chance.levels[level] });
      box.addEventListener("change", () =>
        put({ levels: { ...tipPrefs.chance.levels, [level]: box.checked } }),
      );
      return el("label", {}, box, `${level}x`);
    }),
  );
  const drop = el("input", {
    type: "number",
    min: "0",
    max: "95",
    step: "5",
    value: String(tipPrefs.chance.dropPct),
  });
  drop.setAttribute("aria-label", "Also alert when down this many percent from the first look; 0 for never");
  drop.addEventListener("change", () => {
    const n = Math.round(Number(drop.value));
    if (!Number.isFinite(n) || n < 0 || n > 95) {
      drop.value = String(tipPrefs.chance.dropPct);
      return;
    }
    put({ dropPct: n });
  });
  const clear = el("button", { type: "button", className: "link", textContent: "Clear the coins followed" });
  clear.addEventListener("click", () => {
    chanceList = chanceList ? { ...chanceList, coins: [] } : null;
    void send({ type: "chanceForget" });
    clear.textContent = "Cleared";
  });
  return section(
    "Second Chance",
    toggle(
      "Follow the coins I view",
      "Coins you open on Axiom, Terminal or GMGN, followed for a while after. The list stays in this browser; their addresses go to TrenchScanner for market caps.",
      tipPrefs.chance.enabled,
      "var(--gold)",
      (on) => put({ enabled: on }),
    ),
    pick(
      "Follow each for",
      String(tipPrefs.chance.windowMinutes),
      CHANCE_WINDOWS.map((m) => [String(m), `${windowLabel(m)} after I leave it`] as [string, string]),
      (v) => put({ windowMinutes: Number(v) }),
    ),
    el("div", { className: "sub", textContent: "Alert when it reaches, from my first look:" }),
    levels,
    el("label", { className: "opt" }, el("div", {}, "Also when it's down this many % (0 for never)"), drop),
    toggle(
      "Toast on the page",
      "Its own gold toast, not an alert's",
      tipPrefs.chance.toast,
      "var(--gold)",
      (on) => put({ toast: on }),
    ),
    toggle("Chrome notification", null, tipPrefs.chance.notify, "var(--gold)", (on) => put({ notify: on })),
    clear,
  );
}

function buddyView(settings: OverlaySettings): HTMLElement[] {
  const parts: HTMLElement[] = [];
  if (buddy?.problem === "offline") {
    parts.push(el("p", { className: "status warn", textContent: "Can't reach TrenchScanner. Retrying…" }));
  }
  const answer = buddy?.buddy ?? null;
  // Every way out prunes the maps, as in alertsView.
  if (!answer) {
    pruneMaps(new Set());
    parts.push(el("p", { className: "status", textContent: "Reading your wallet's trades…" }));
    return parts;
  }
  const unlinked = notLinked(answer);
  if (unlinked.length > 0) parts.push(notLinkedNote(unlinked));
  if (answer.coins.length === 0) {
    pruneMaps(new Set());
    parts.push(
      section(
        "Trade Buddy",
        el("p", {
          textContent:
            "Coins your connected wallet buys show up here, from any site you trade on, with their token card, bubble map and your PnL.",
        }),
        el("p", {
          className: "note",
          textContent:
            "Held coins stay listed; sold ones for a day. Trades are read from the chain, usually within seconds. Trading from Axiom's, Terminal's or another wallet? Link it on TrenchScanner's Settings → Trade Buddy wallets.",
        }),
      ),
    );
    return parts;
  }
  const now = Date.now();
  if (answer.summary && answer.summary.trades > 0) parts.push(summaryBlock(answer.summary));
  const list = el("div", { className: "list" });
  const shownMaps = new Set<string>();
  for (const coin of answer.coins) {
    const card = buddyCard(coin, settings, answer.pro, now, answer.wallets ?? []);
    const why = card.querySelector("details.why") as HTMLDetailsElement | null;
    if (why) {
      why.open = openWhy.has(coin.mint);
      why.addEventListener("toggle", () => (why.open ? openWhy.add(coin.mint) : openWhy.delete(coin.mint)));
    }
    const trade = card.querySelector("details.trade") as HTMLDetailsElement | null;
    if (trade) {
      trade.open = openTrades.has(coin.mint);
      trade.addEventListener("toggle", () =>
        trade.open ? openTrades.add(coin.mint) : openTrades.delete(coin.mint),
      );
    }
    // The condensed map shows by itself; the full one on a click (user ask 2026-12-17).
    const isOpen = () => openMaps.has(coin.mint);
    withMap(
      card,
      coin.mint,
      isOpen,
      (on) => (on ? openMaps.add(coin.mint) : openMaps.delete(coin.mint)),
      settings,
    );
    if (isOpen()) shownMaps.add(coin.mint);
    // The trade box sits last, under the map.
    if (trade) card.append(trade);
    list.append(card);
  }
  pruneMaps(shownMaps);
  void loadMinis(answer.coins.slice(0, MINI_COINS).map((c) => c.mint));
  parts.push(list);
  if (answer.solUsd !== null)
    parts.push(
      el("p", {
        className: "note pad",
        textContent: `PnL in SOL at $${Math.round(answer.solUsd)} a SOL, as TrenchScanner's Portfolio prices it.`,
      }),
    );
  return parts;
}

/**
 * Settings, condensed (user ask 2026-12-16): seventeen sections had grown into one long page. They
 * sit in four groups behind a switch, each folded to one line with a chip saying what it is set
 * to, and a search box finds a setting in any group. The settings view isn't redrawn while open
 * (poll), so which group, search and folds are open is kept here for when it is drawn again.
 */
type SetGroup = "alerts" | "pages" | "rings" | "account";
const SET_GROUPS: readonly [SetGroup, string][] = [
  ["alerts", "Alerts"],
  ["pages", "Pages"],
  ["rings", "Rings"],
  ["account", "Account"],
];
let setGroup: SetGroup = "alerts";
let setQuery = "";
const openSets = new Set<string>();

interface SetItem {
  group: SetGroup;
  node: HTMLElement;
  /** What the section is set to, in a word or two; null for no chip. */
  chip: () => string | null;
  /** The chip lights up while this is true. */
  lit?: () => boolean;
}

const onOff = (on: boolean) => (on ? "On" : "Off");
const ofOn = (flags: readonly boolean[]) => `${flags.filter(Boolean).length} of ${flags.length} on`;

/** Folds each section to a line with its chip, under the group switch and the search box. */
function foldSettings(items: readonly SetItem[]): HTMLElement[] {
  const folds = items.map((item) => {
    const [head, ...rest] = [...item.node.childNodes];
    const title = head?.textContent ?? "";
    const chip = el("span", { className: "state" });
    const details = el(
      "details",
      { className: `set g-${item.group}` },
      el("summary", {}, el("span", { className: "t", textContent: title }), chip),
      el("div", { className: "setbody" }, ...rest),
    );
    details.open = openSets.has(title);
    details.addEventListener("toggle", () => {
      // A search opens its hits; only the reader's own clicks are kept.
      if (setQuery.trim()) return;
      if (details.open) openSets.add(title);
      else openSets.delete(title);
    });
    const paint = () => {
      const text = item.chip();
      chip.textContent = text ?? "";
      chip.hidden = text === null;
      chip.classList.toggle("lit", item.lit?.() ?? false);
    };
    return { item, title, details, paint };
  });
  const paintAll = () => folds.forEach((f) => f.paint());
  // Every control saves on change or click: the chips follow straight after.
  for (const f of folds) {
    f.details.addEventListener("change", paintAll);
    f.details.addEventListener("click", paintAll);
  }
  paintAll();

  const none = el("p", { className: "note pad", textContent: "No setting matches." });
  const segs = SET_GROUPS.map(([id, label]) => {
    const count = folds.filter((f) => f.item.group === id).length;
    const b = el(
      "button",
      { type: "button", className: `seg g-${id}` },
      label,
      el("span", { className: "n", textContent: String(count) }),
    );
    b.addEventListener("click", () => {
      setGroup = id;
      setQuery = "";
      search.value = "";
      apply();
    });
    return { id, b };
  });
  const search = el("input", { type: "search", placeholder: "Find a setting", value: setQuery });
  search.setAttribute("aria-label", "Find a setting");
  search.addEventListener("input", () => {
    setQuery = search.value;
    apply();
  });
  const apply = () => {
    const q = setQuery.trim().toLowerCase();
    let shown = 0;
    for (const f of folds) {
      const hit = q ? (f.details.textContent ?? "").toLowerCase().includes(q) : f.item.group === setGroup;
      f.details.hidden = !hit;
      f.details.open = q ? hit : openSets.has(f.title);
      if (hit) shown++;
    }
    for (const { id, b } of segs) {
      const on = !q && id === setGroup;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    }
    none.hidden = shown > 0;
  };
  apply();
  const head = el(
    "div",
    { className: "sethead" },
    el("div", { className: "segs" }, ...segs.map((s) => s.b)),
    search,
  );
  return [head, ...folds.map((f) => f.details), none];
}

function settingsView(current: OverlaySettings): HTMLElement[] {
  const settings: OverlaySettings = structuredClone(current);
  const save = () => {
    if (status) status.settings = structuredClone(settings);
    void send({ type: "saveSettings", settings });
  };
  const show = section(
    "Which alerts",
    toggle(
      "Model alerts",
      "Your followed models' calls",
      settings.rings.modelAlerts,
      "var(--model)",
      (on) => {
        settings.rings.modelAlerts = on;
        save();
      },
    ),
    toggle("Filter matches", "Your active filters", settings.rings.filterMatches, "var(--filter)", (on) => {
      settings.rings.filterMatches = on;
      save();
    }),
    ...(status?.aiReviews
      ? [
          toggle(
            "Only when the AI says buy",
            "For model alerts",
            settings.rings.aiBuyOnly,
            "var(--model)",
            (on) => {
              settings.rings.aiBuyOnly = on;
              save();
            },
          ),
        ]
      : []),
    toggle("Red edge past a flag's limit", null, settings.rings.riskRing, "var(--risk)", (on) => {
      settings.rings.riskRing = on;
      save();
    }),
  );

  const flags = FLAG_IDS.map((id) => {
    const pref = settings.flags[id];
    const meta = FLAG_LABELS[id];
    const box = el("input", { type: "checkbox", className: "switch", checked: pref.on });
    box.style.setProperty("--accent", "var(--risk)");
    box.setAttribute("aria-label", meta.label);
    box.addEventListener("change", () => {
      pref.on = box.checked;
      save();
    });
    const row = el("div", { className: "flag" }, box, el("span", { textContent: meta.label }));
    if (pref.threshold === null) row.append(el("span"));
    else {
      const limit = el("input", { type: "number", min: "0", step: "1", value: String(pref.threshold) });
      limit.setAttribute("aria-label", `${meta.label} limit`);
      limit.addEventListener("change", () => {
        const value = Number(limit.value);
        if (Number.isFinite(value) && value >= 0) {
          pref.threshold = value;
          save();
        }
      });
      row.append(limit);
    }
    return row;
  });

  const sites = el(
    "div",
    { className: "sites" },
    ...SITES.map((site) => {
      const box = el("input", { type: "checkbox", checked: settings.sites[site] });
      box.addEventListener("change", () => {
        settings.sites[site] = box.checked;
        save();
      });
      return el("label", {}, box, SITE_NAMES[site]);
    }),
  );
  const rings = ringDisplaySections(settings);

  const disconnect = el("button", { className: "link", textContent: "Disconnect this browser" });
  disconnect.addEventListener("click", async () => {
    await send({ type: "disconnect" });
    feed = null;
    buddy = null;
    seen = null;
    pruneMaps(new Set());
    void refresh();
  });

  const t = () => tipPrefs;
  const items: SetItem[] = [
    {
      group: "alerts",
      node: show,
      chip: () =>
        ofOn([
          settings.rings.modelAlerts,
          settings.rings.filterMatches,
          ...(status?.aiReviews ? [settings.rings.aiBuyOnly] : []),
          settings.rings.riskRing,
        ]),
      lit: () => settings.rings.modelAlerts || settings.rings.filterMatches,
    },
    {
      group: "alerts",
      node: panelSection(),
      chip: () => ofOn([t().panel.hideUnsafe, t().panel.notify, t().panel.badge]),
      lit: () => t().panel.notify,
    },
    {
      group: "alerts",
      node: runsSection(),
      chip: () =>
        t().runs.enabled
          ? RUN_LEVELS.filter((l) => t().runs.levels[l])
              .map((l) => `${l}x`)
              .join(" ") || "On"
          : "Off",
      lit: () => t().runs.enabled,
    },
    {
      group: "alerts",
      node: chanceSection(),
      chip: () => (t().chance.enabled ? windowLabel(t().chance.windowMinutes) : "Off"),
      lit: () => t().chance.enabled,
    },
    {
      group: "alerts",
      node: buddyWalletsSection(),
      chip: () => {
        const n = Math.max(1, buddy?.buddy?.wallets?.length ?? 1);
        return `${n} wallet${n === 1 ? "" : "s"}`;
      },
    },
    {
      group: "pages",
      node: section(
        "Sites",
        sites,
        // One switch per site does both (extension bug scan 2026-12-16): the cards' link to it, and
        // the rings, pills and alerts on its pages (content/main.ts). It read "Open tokens on", so
        // turning a link off turned that site's rings off without a word.
        el("p", {
          className: "note",
          textContent:
            "A site turned off loses its link on the cards, and its pages show no rings, pills or alerts.",
        }),
      ),
      chip: () => `${SITES.filter((s) => settings.sites[s]).length} of ${SITES.length}`,
      lit: () => SITES.some((s) => settings.sites[s]),
    },
    { group: "pages", node: rings.toast, chip: () => onOff(t().toast.enabled), lit: () => t().toast.enabled },
    {
      group: "pages",
      node: rings.safety,
      chip: () => ({ off: "Off", hide: "Hide", mark: "Mark" })[t().safety.mode],
      lit: () => t().safety.mode !== "off",
    },
    {
      group: "pages",
      node: rings.limits,
      chip: () => {
        const set = Object.keys(t().limits.values).length;
        return t().limits.mode === "off"
          ? "Off"
          : `${t().limits.mode === "dim" ? "Dim" : "Hide"} · ${set} set`;
      },
      lit: () => t().limits.mode !== "off" && Object.keys(t().limits.values).length > 0,
    },
    {
      group: "pages",
      node: rings.mapTab,
      chip: () => ofOn([t().mapTab.enabled, t().mapTab.autoOpen, t().holderMarks.enabled]),
      lit: () => t().mapTab.enabled || t().holderMarks.enabled,
    },
    {
      group: "pages",
      node: rings.board,
      chip: () => onOff(t().boardStats.enabled),
      lit: () => t().boardStats.enabled,
    },
    {
      group: "rings",
      node: rings.pill,
      chip: () => {
        const n = t().pill.order.filter((p) => partOn(p, t().pill, false)).length;
        return n === 0 ? "Dot only" : `${n} part${n === 1 ? "" : "s"}`;
      },
    },
    {
      group: "rings",
      node: rings.second,
      chip: () => onOff(t().second.enabled),
      lit: () => t().second.enabled,
    },
    {
      group: "rings",
      node: rings.tip,
      chip: () => `${t().order.filter((line) => lineOn(line, t(), settings)).length} lines`,
    },
    {
      group: "rings",
      node: section("Flags, with limits", ...flags),
      chip: () => `${FLAG_IDS.filter((id) => settings.flags[id].on).length} of ${FLAG_IDS.length} on`,
    },
    {
      group: "rings",
      node: rings.signals,
      chip: () => {
        const n = Object.keys(t().signals).length;
        return n ? `${n} styled` : null;
      },
    },
    {
      group: "rings",
      node: rings.colors,
      chip: () => (Object.keys(t().colors).length ? "Custom" : "Default"),
    },
    {
      group: "account",
      node: section(
        "Account",
        pick<OpenAs>(
          "Open the panel",
          openAs,
          [
            ["sidebar", "Beside the page"],
            ["popout", "In its own window"],
          ],
          (mode) => {
            openAs = mode;
            void send({ type: "openAs", mode });
          },
        ),
        el("p", {
          className: "note",
          textContent:
            "This extension reads the token addresses on Axiom, Terminal and GMGN boards to ring your alerts. It never reads your logins. No address leaves the browser except an alerted coin's, for its map totals, the coin page you open, for its map and holder markers and, while Second Chance is on, its market cap, and, only while the safety screen or the pill on every coin is on, the coins on the board.",
        }),
        disconnect,
      ),
      chip: () => status?.wallet ?? null,
      lit: () => true,
    },
  ];
  return foldSettings(items);
}

/**
 * An ordered list of switches with up and down buttons: the tooltip's lines and each pill's parts.
 * `get` reads the current list from tipPrefs, `put` stores a changed one there.
 */
function orderedList<T extends string>(
  get: () => ListPrefs<T>,
  put: (list: ListPrefs<T>) => void,
  isOn: (item: T) => boolean,
  label: (item: T) => string,
): { list: HTMLElement; fill: () => void } {
  const list = el("div", { className: "tiplines" });
  const save = () => void send({ type: "saveTooltip", prefs: tipPrefs });
  const fill = () => {
    const current = get();
    list.replaceChildren(
      ...current.order.map((item, i) => {
        const name = label(item);
        const on = el("input", { type: "checkbox", className: "switch", checked: isOn(item) });
        on.setAttribute("aria-label", `Show ${name}`);
        on.addEventListener("change", () => {
          const now = get();
          put({ ...now, on: { ...now.on, [item]: on.checked } });
          save();
        });
        const move = (by: number, glyph: string, where: string) => {
          const b = el("button", {
            className: "move",
            textContent: glyph,
            disabled: i + by < 0 || i + by >= current.order.length,
          });
          b.setAttribute("aria-label", `Move ${name} ${where}`);
          b.addEventListener("click", () => {
            const now = get();
            const order = [...now.order];
            [order[i], order[i + by]] = [order[i + by]!, order[i]!];
            put({ ...now, order });
            save();
            fill();
            (
              list.children[i + by]?.querySelectorAll("button.move")[by < 0 ? 0 : 1] as
                HTMLElement | undefined
            )?.focus();
          });
          return b;
        };
        return el(
          "div",
          { className: "tipline" },
          on,
          el("span", { textContent: name }),
          move(-1, "↑", "up"),
          move(1, "↓", "down"),
        );
      }),
    );
  };
  fill();
  return { list, fill };
}

type RingBox =
  "pill" | "second" | "board" | "limits" | "tip" | "toast" | "safety" | "mapTab" | "signals" | "colors";

/**
 * Rings: what each ring's pill says, an optional second pill, and the tooltip's lines, each
 * in the reader's order. Kept in this browser (shared/tooltip.ts).
 */
function ringDisplaySections(settings: OverlaySettings): Record<RingBox, HTMLElement> {
  const save = () => void send({ type: "saveTooltip", prefs: tipPrefs });
  const reset = (what: string, apply: () => void, refill: () => void) => {
    const b = el("button", { className: "link", textContent: `Reset ${what}` });
    b.addEventListener("click", () => {
      apply();
      save();
      refill();
    });
    return b;
  };

  const pill = orderedList<PillPart>(
    () => tipPrefs.pill,
    (list) => (tipPrefs = { ...tipPrefs, pill: list }),
    (part) => partOn(part, tipPrefs.pill, false),
    pillLabel,
  );
  const dot = toggle("Red dot past a flag's limit", null, tipPrefs.riskDot, "var(--risk)", (on) => {
    tipPrefs = { ...tipPrefs, riskDot: on };
    save();
  });
  const pillBox = section(
    "Ring pill",
    el("p", {
      className: "note",
      textContent: "What the pill on a ring says, left to right. With nothing on, it's just the dot.",
    }),
    dot,
    pill.list,
    reset(
      "pill",
      () => {
        tipPrefs = { ...tipPrefs, pill: DEFAULT_TOOLTIP.pill, riskDot: true };
        dot.querySelector("input")!.checked = true;
      },
      pill.fill,
    ),
  );

  const second = orderedList<PillPart>(
    () => tipPrefs.second,
    (list) => (tipPrefs = { ...tipPrefs, second: { ...list, enabled: tipPrefs.second.enabled } }),
    (part) => partOn(part, tipPrefs.second, true),
    pillLabel,
  );
  second.list.hidden = !tipPrefs.second.enabled;
  const secondBox = section(
    "Second pill",
    toggle(
      "Show a second pill",
      "More of the coin's numbers beside the first",
      tipPrefs.second.enabled,
      "var(--filter)",
      (on) => {
        tipPrefs = { ...tipPrefs, second: { ...tipPrefs.second, enabled: on } };
        second.list.hidden = !on;
        save();
      },
    ),
    second.list,
  );

  const tip = orderedList<TipLine>(
    () => tipPrefs,
    (list) => (tipPrefs = { ...tipPrefs, ...list }),
    (line) => lineOn(line, tipPrefs, settings),
    tipLabel,
  );
  const tipBox = section(
    "Ring tooltip",
    el("p", {
      className: "note",
      textContent: "Lines shown when you point at a ring's pill, top to bottom.",
    }),
    tip.list,
    reset("tooltip", () => (tipPrefs = { ...tipPrefs, order: DEFAULT_TOOLTIP.order, on: {} }), tip.fill),
  );
  const boardAge = el("input", {
    type: "number",
    min: "1",
    max: "1440",
    step: "1",
    value: String(tipPrefs.boardStats.maxAgeMinutes),
  });
  boardAge.setAttribute("aria-label", "Only numbers this many minutes old or newer");
  boardAge.addEventListener("change", () => {
    const n = Math.round(Number(boardAge.value));
    if (!Number.isFinite(n) || n < 1 || n > 1440) {
      boardAge.value = String(tipPrefs.boardStats.maxAgeMinutes);
      return;
    }
    tipPrefs = { ...tipPrefs, boardStats: { ...tipPrefs.boardStats, maxAgeMinutes: n } };
    save();
  });
  const boardBox = section(
    "Pill on every coin",
    toggle(
      "Show the pill on coins that aren't alerts",
      "The ring pill in grey on every feed coin with fresh numbers. Sends the board's addresses to TrenchScanner while on.",
      tipPrefs.boardStats.enabled,
      "var(--filter)",
      (on) => {
        tipPrefs = { ...tipPrefs, boardStats: { ...tipPrefs.boardStats, enabled: on } };
        save();
      },
    ),
    el("label", { className: "opt" }, el("div", {}, "Only numbers at most this many minutes old"), boardAge),
  );
  return {
    pill: pillBox,
    second: secondBox,
    board: boardBox,
    limits: limitsSection(),
    tip: tipBox,
    toast: toastSection(),
    safety: safetySection(),
    mapTab: mapTabSection(),
    signals: signalSection(),
    colors: colorSection(),
  };
}

/** Rings: the on-page alert, off by default, every part of it the reader's. */
function toastSection(): HTMLElement {
  const save = () => void send({ type: "saveTooltip", prefs: tipPrefs });
  const set = (change: Partial<ToastPrefs>) => {
    tipPrefs = { ...tipPrefs, toast: { ...tipPrefs.toast, ...change } };
    save();
  };
  const t = () => tipPrefs.toast;
  const number = (label: string, value: number, min: number, max: number, apply: (n: number) => void) => {
    const input = el("input", {
      type: "number",
      min: String(min),
      max: String(max),
      step: "1",
      value: String(value),
    });
    input.setAttribute("aria-label", label);
    input.addEventListener("change", () => {
      const n = Number(input.value);
      if (Number.isFinite(n) && n >= min && n <= max) apply(Math.round(n));
      else input.value = String(value);
    });
    return el("label", { className: "flag" }, el("span"), el("span", { textContent: label }), input);
  };
  const choice = <T extends string>(
    label: string,
    value: T,
    options: readonly [T, string][],
    apply: (v: T) => void,
  ) => {
    const select = el(
      "select",
      {},
      ...options.map(([v, text]) => el("option", { value: v, textContent: text, selected: v === value })),
    );
    select.setAttribute("aria-label", label);
    select.addEventListener("change", () => apply(select.value as T));
    return el("label", { className: "pick" }, el("span", { textContent: label }), select);
  };
  const sites = el(
    "div",
    { className: "sites" },
    ...SITES.map((site) => {
      const box = el("input", { type: "checkbox", checked: t().sites[site] });
      box.addEventListener("change", () => set({ sites: { ...t().sites, [site]: box.checked } }));
      return el("label", {}, box, SITE_NAMES[site]);
    }),
  );
  const parts = orderedList<PillPart>(
    () => t().parts,
    (list) => (tipPrefs = { ...tipPrefs, toast: { ...t(), parts: list } }),
    (part) => toastPartOn(part, t().parts),
    pillLabel,
  );
  const details = el(
    "div",
    { className: "toastopts" },
    toggle("Model alerts", null, t().models, "var(--model)", (on) => set({ models: on })),
    toggle("Filter matches", null, t().filters, "var(--filter)", (on) => set({ filters: on })),
    ...(status?.aiReviews
      ? [
          toggle("Only when the AI says buy", "For model alerts", t().aiBuyOnly, "var(--model)", (on) =>
            set({ aiBuyOnly: on }),
          ),
        ]
      : []),
    number("Model's quoted 2x rate at least (%)", t().minOdds, 0, 100, (n) => set({ minOdds: n })),
    choice(
      "Where",
      t().position,
      [
        ["top-right", "Top right"],
        ["top-left", "Top left"],
        ["bottom-right", "Bottom right"],
        ["bottom-left", "Bottom left"],
      ],
      (v) => set({ position: v }),
    ),
    number("Seconds on screen (0 keeps it)", t().seconds, 0, 600, (n) => set({ seconds: n })),
    number("At most on screen", t().maxShown, 1, 10, (n) => set({ maxShown: n })),
    toggle("Sound", null, t().sound, "var(--filter)", (on) => set({ sound: on })),
    choice(
      "A click",
      t().click,
      [
        ["site", "Opens the coin on that site"],
        ["trenchscanner", "Opens it on TrenchScanner"],
        ["none", "Does nothing"],
      ],
      (v) => set({ click: v }),
    ),
    el("div", { className: "sub", textContent: "On" }),
    sites,
    el("div", { className: "sub", textContent: "What it says" }),
    parts.list,
  );
  details.hidden = !t().enabled;
  return section(
    "On-page alerts",
    toggle(
      "Show a toast on the board",
      "When a new alert lands in your feed",
      t().enabled,
      "var(--model)",
      (on) => {
        set({ enabled: on });
        details.hidden = !on;
      },
    ),
    details,
  );
}

/** A labelled drop-down. */
function pick<T extends string>(
  label: string,
  value: T,
  options: readonly [T, string][],
  apply: (v: T) => void,
): HTMLElement {
  const select = el(
    "select",
    {},
    ...options.map(([v, text]) => el("option", { value: v, textContent: text, selected: v === value })),
  );
  select.setAttribute("aria-label", label);
  select.addEventListener("change", () => apply(select.value as T));
  return el("label", { className: "pick" }, el("span", { textContent: label }), select);
}

const COLUMN_NAMES: Record<BoardColumn, string> = {
  new: "New",
  soon: "About to graduate",
  graduated: "Graduated",
  other: "Trending and other lists",
};

/** Rings: coins failing the safety screen on the boards, off by default. */
function safetySection(): HTMLElement {
  const columns = el(
    "div",
    { className: "sites columns" },
    ...BOARD_COLUMNS.map((column) => {
      const box = el("input", { type: "checkbox", checked: tipPrefs.safety.columns[column] });
      box.addEventListener("change", () => {
        tipPrefs = {
          ...tipPrefs,
          safety: { ...tipPrefs.safety, columns: { ...tipPrefs.safety.columns, [column]: box.checked } },
        };
        void send({ type: "saveTooltip", prefs: tipPrefs });
      });
      return el("label", {}, box, COLUMN_NAMES[column]);
    }),
  );
  columns.hidden = tipPrefs.safety.mode === "off";
  return section(
    "Safety screen on the boards",
    pick<SafetyMode>(
      "Coins failing it",
      tipPrefs.safety.mode,
      [
        ["off", "Show as usual"],
        ["hide", "Hide them"],
        ["mark", "Mark them with an X"],
      ],
      (mode) => {
        tipPrefs = { ...tipPrefs, safety: { ...tipPrefs.safety, mode } };
        void send({ type: "saveTooltip", prefs: tipPrefs });
        columns.hidden = mode === "off";
      },
    ),
    columns,
    el("p", {
      className: "note",
      textContent:
        "On Pulse, Trenches, Discover and Trending, until a newer scan passes. Unscanned coins stay. Sends the board's addresses to TrenchScanner while on.",
    }),
  );
}

/** Rings: the coin window and the holder markers on a coin's page. */
function mapTabSection(): HTMLElement {
  return section(
    "On a coin's page",
    toggle(
      "Coin window",
      "A movable window with the coin's bubble map, card and tagged holders, opened from a Bubble map tab. Asks TrenchScanner about the coin you open.",
      tipPrefs.mapTab.enabled,
      "var(--filter)",
      (on) => {
        tipPrefs = { ...tipPrefs, mapTab: { ...tipPrefs.mapTab, enabled: on } };
        void send({ type: "saveTooltip", prefs: tipPrefs });
      },
    ),
    toggle(
      "Open it on every coin",
      "Closing it keeps it closed for that coin.",
      tipPrefs.mapTab.autoOpen,
      "var(--filter)",
      (on) => {
        tipPrefs = { ...tipPrefs, mapTab: { ...tipPrefs.mapTab, autoOpen: on } };
        void send({ type: "saveTooltip", prefs: tipPrefs });
      },
    ),
    toggle(
      "Holder markers",
      "Tags known top holders (clusters, Block 0/1 and other snipers, fresh, CEX, dev-tied) wherever the page names them.",
      tipPrefs.holderMarks.enabled,
      "var(--filter)",
      (on) => {
        tipPrefs = { ...tipPrefs, holderMarks: { enabled: on } };
        void send({ type: "saveTooltip", prefs: tipPrefs });
      },
    ),
  );
}

/** The models and filters to style: those in the feed now, and those already given a look. */
export function signalChoices(
  tokens: readonly {
    modelCalls: { model: string; name: string | null }[];
    filterMatches: { filterId: string; filterName: string }[];
  }[],
  styled: Partial<Record<SignalKey, SignalStyle>>,
): { key: SignalKey; name: string; kind: "model" | "filter" }[] {
  const out = new Map<SignalKey, { key: SignalKey; name: string; kind: "model" | "filter" }>();
  for (const t of tokens) {
    for (const c of t.modelCalls)
      out.set(`model:${c.model}`, { key: `model:${c.model}`, name: c.name ?? c.model, kind: "model" });
    for (const m of t.filterMatches)
      out.set(`filter:${m.filterId}`, { key: `filter:${m.filterId}`, name: m.filterName, kind: "filter" });
  }
  for (const [key, style] of Object.entries(styled) as [SignalKey, SignalStyle][]) {
    if (out.has(key)) continue;
    const kind = key.startsWith("model:") ? "model" : "filter";
    out.set(key, { key, name: style.name ?? key.slice(kind.length + 1), kind });
  }
  return [...out.values()].sort((a, b) =>
    a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "model" ? -1 : 1,
  );
}

/** The panel's own options: unsafe alerts left out, notifications and the icon's count. */
function panelSection(): HTMLElement {
  const put = (change: Partial<TooltipPrefs["panel"]>) => {
    tipPrefs = { ...tipPrefs, panel: { ...tipPrefs.panel, ...change } };
    void send({ type: "saveTooltip", prefs: tipPrefs });
  };
  return section(
    "Feed and notifications",
    toggle(
      "Hide coins failing the safety screen",
      "Back once a newer scan passes them",
      tipPrefs.panel.hideUnsafe,
      "var(--risk)",
      (on) => put({ hideUnsafe: on }),
    ),
    toggle(
      "Notify me of new alerts",
      "A Chrome notification for each, even with the panel closed",
      tipPrefs.panel.notify,
      "var(--model)",
      (on) => put({ notify: on }),
    ),
    toggle(
      "Unread count on the toolbar icon",
      "Alerts you haven't seen in the panel yet",
      tipPrefs.panel.badge,
      "var(--filter)",
      (on) => put({ badge: on }),
    ),
    ...snoozedRow(),
  );
}

/** How many coins are snoozed, and a button that wakes them all. */
function snoozedRow(): HTMLElement[] {
  const count = Object.keys(tipPrefs.snoozed).filter((m) => snoozed(tipPrefs, m)).length;
  if (count === 0) return [];
  const wake = el("button", { className: "link", textContent: "Wake them all" });
  wake.addEventListener("click", () => {
    tipPrefs = { ...tipPrefs, snoozed: {} };
    void send({ type: "saveTooltip", prefs: tipPrefs });
    wake.disabled = true;
    wake.textContent = "Woken";
  });
  return [
    el("p", { className: "note", textContent: `${count} coin${count === 1 ? "" : "s"} snoozed. ` }, wake),
  ];
}

/**
 * Run alerts (user ask 2026-10-27): a notification when an alert reaches 2x, 3x, 5x or 10x its
 * alert's market cap, and when it falls a set share below it. In both builds.
 */
function runsSection(): HTMLElement {
  const put = (change: Partial<TooltipPrefs["runs"]>) => {
    tipPrefs = { ...tipPrefs, runs: { ...tipPrefs.runs, ...change } };
    void send({ type: "saveTooltip", prefs: tipPrefs });
  };
  const levels = el(
    "div",
    { className: "sites levels" },
    ...RUN_LEVELS.map((level) => {
      const box = el("input", { type: "checkbox", checked: tipPrefs.runs.levels[level] });
      box.addEventListener("change", () =>
        put({ levels: { ...tipPrefs.runs.levels, [level]: box.checked } }),
      );
      return el("label", {}, box, `${level}x`);
    }),
  );
  const drop = el("input", {
    type: "number",
    min: "0",
    max: "95",
    step: "5",
    value: String(tipPrefs.runs.dropPct),
  });
  drop.setAttribute("aria-label", "Notify when down this many percent from the alert; 0 for never");
  drop.addEventListener("change", () => {
    const n = Math.round(Number(drop.value));
    if (!Number.isFinite(n) || n < 0 || n > 95) {
      drop.value = String(tipPrefs.runs.dropPct);
      return;
    }
    put({ dropPct: n });
  });
  return section(
    "Run alerts",
    toggle(
      "Notify me when an alert runs",
      "Once per multiple of its alert's market cap. A peak isn't a win: wins are 2x within 15 minutes, before a 50% drop.",
      tipPrefs.runs.enabled,
      "var(--ok)",
      (on) => put({ enabled: on }),
    ),
    levels,
    el(
      "label",
      { className: "opt" },
      el("div", {}, "Also when it's down this many % from its alert (0 for never)"),
      drop,
    ),
  );
}

/** TrenchScanner's Settings, where the reader links (and unlinks) Trade Buddy's wallets. */
const LINK_WALLETS_URL = "https://trenchscanner.app/#settings";

function linkWalletsButton(label = "Link a wallet on TrenchScanner"): HTMLAnchorElement {
  return el("a", {
    href: LINK_WALLETS_URL,
    target: "_blank",
    rel: "noopener noreferrer",
    className: "button",
    textContent: label,
  });
}

/**
 * Wallets added in this panel before 0.9.2 that aren't linked to the account, so Trade Buddy no
 * longer follows them (user decision 2026-10-27, Card 11): the API's `notLinked`, and any the panel
 * kept that the answer doesn't follow.
 */
function notLinked(answer: BuddyAnswer | null): string[] {
  const followed = new Set(answer?.wallets ?? []);
  const kept = answer ? tipPrefs.buddyWallets.filter((w) => !followed.has(w)) : [];
  return [...new Set([...(answer?.notLinked ?? []), ...kept])];
}

function notLinkedNote(wallets: string[]): HTMLElement {
  const which = wallets.map(shortWallet).join(", ");
  return el(
    "div",
    { className: "status warn" },
    el("p", {
      textContent: `${wallets.length === 1 ? `${which} isn't` : `${which} aren't`} linked to your account, so Trade Buddy doesn't follow ${wallets.length === 1 ? "it" : "them"}. Link each on TrenchScanner's Settings → Trade Buddy wallets by signing with it.`,
    }),
    linkWalletsButton("Link on TrenchScanner"),
  );
}

/**
 * The reader's other wallets for Trade Buddy (user ask 2026-10-27): trades made from Axiom's,
 * Terminal's or any other wallet of theirs show up too. Since 0.9.2 they are linked on
 * TrenchScanner's Settings by signing with each (user decision 2026-10-27, Card 11), and the API
 * follows every linked one, three at most. This lists them from the last Trade Buddy answer, and
 * the wallets added here before that still wait to be linked.
 */
function buddyWalletsSection(): HTMLElement {
  const list = el("div", { className: "wallets" });
  // Admins link and unlink by pasting an address (user decision 2026-12-16); everyone else signs
  // with each wallet on TrenchScanner's Settings (Card 11), which the API holds to.
  const admin = status?.aiReviews === true;
  const said = el("p", { className: "note", hidden: true });
  const say = (text: string | null, bad = false) => {
    said.textContent = text ?? "";
    said.hidden = text === null;
    said.className = bad ? "note warn" : "note";
  };
  const reread = async () => {
    const next = await send<BuddyRead>({ type: "buddy" });
    if (next?.buddy) buddy = next;
    fill();
  };
  const change = async (wallet: string, link: boolean) => {
    const failed = await send<number | null>({ type: "buddyWallet", wallet, link });
    if (failed === null) {
      say(link ? `Linked ${shortWallet(wallet)}.` : `Unlinked ${shortWallet(wallet)}.`);
      await reread();
      return true;
    }
    say(walletProblem(failed, link), true);
    return false;
  };
  const fill = () => {
    const answer = buddy?.buddy ?? null;
    const linked = (answer?.wallets ?? []).slice(1);
    const waiting = notLinked(answer);
    const rows: HTMLElement[] = [
      ...linked.map((wallet) => {
        const row = el(
          "div",
          { className: "row" },
          el("code", { textContent: shortWallet(wallet), title: wallet }),
          el("span", { className: "note", textContent: "Linked" }),
        );
        if (admin) {
          const unlink = el("button", { className: "link", textContent: "Unlink" });
          unlink.addEventListener("click", () => {
            unlink.disabled = true;
            void change(wallet, false).then((ok) => (unlink.disabled = ok));
          });
          row.append(unlink);
        }
        return row;
      }),
      ...(answer ? waiting : tipPrefs.buddyWallets).map((wallet) => {
        const remove = el("button", { className: "link", textContent: "Remove" });
        remove.addEventListener("click", () => {
          tipPrefs = { ...tipPrefs, buddyWallets: tipPrefs.buddyWallets.filter((w) => w !== wallet) };
          void send({ type: "saveTooltip", prefs: tipPrefs });
          row.remove();
        });
        const row = el(
          "div",
          { className: "row" },
          el("code", { textContent: shortWallet(wallet), title: wallet }),
          el("span", { className: "note", textContent: answer ? "Not linked" : "" }),
          remove,
        );
        return row;
      }),
    ];
    list.replaceChildren(...rows);
  };
  fill();
  const parts: Node[] = [
    el("p", {
      className: "note",
      textContent: admin
        ? `Your account's wallet is always followed. As an admin you can link up to ${MAX_BUDDY_WALLETS} more by pasting an address or an explorer link.`
        : `Your account's wallet is always followed. Link up to ${MAX_BUDDY_WALLETS} more (Axiom's, Terminal's, a bot's) on TrenchScanner's Settings to see their trades and PnL too.${buddy?.buddy ? "" : " Open Trade Buddy to see which are linked."}`,
    }),
    list,
  ];
  if (admin) {
    const input = el("input", {
      type: "text",
      placeholder: "Wallet address or explorer link",
      spellcheck: false,
    });
    input.setAttribute("aria-label", "Wallet address to link");
    input.autocomplete = "off";
    const go = el("button", { type: "submit", className: "primary", textContent: "Link" });
    const form = el("form", { className: "paste" }, input, go);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const pasted = walletFromPaste(input.value);
      if ("problem" in pasted) {
        say(pasted.problem, true);
        return;
      }
      input.value = pasted.wallet;
      go.disabled = true;
      void change(pasted.wallet, true).then((ok) => {
        go.disabled = false;
        if (ok) input.value = "";
      });
    });
    parts.push(form, said);
  } else parts.push(linkWalletsButton());
  return section("Trade Buddy wallets", ...parts);
}

/** Why the API refused an admin's link or unlink, in words. */
function walletProblem(status: number, link: boolean): string {
  if (status === 400) return "That isn't a wallet address TrenchScanner takes (or it's the account's own).";
  if (status === 403) return "Only admins link by pasting. Link on TrenchScanner's Settings by signing.";
  if (status === 404) return "That wallet wasn't linked.";
  if (status === 409) return `${MAX_BUDDY_WALLETS} wallets are linked already. Unlink one first.`;
  if (status === 429) return "Too many wallets linked today. Try again tomorrow.";
  if (status === 401) return "TrenchScanner no longer takes this browser's key. Connect again.";
  return link
    ? "Couldn't reach TrenchScanner to link it. Try again."
    : "Couldn't reach TrenchScanner. Try again.";
}

/** Rings: the reader's own limits, dimming or hiding board coins past them (user ask 2026-10-27). */
function limitsSection(): HTMLElement {
  const save = () => void send({ type: "saveTooltip", prefs: tipPrefs });
  const mode = pick<LimitMode>(
    "Coins past a limit",
    tipPrefs.limits.mode,
    [
      ["off", "Leave them"],
      ["dim", "Dim them"],
      ["hide", "Hide them"],
    ],
    (m) => {
      tipPrefs = { ...tipPrefs, limits: { ...tipPrefs.limits, mode: m } };
      save();
    },
  );
  const rows = LIMIT_IDS.map((id) => {
    const meta = FLAG_LABELS[id];
    const current = tipPrefs.limits.values[id];
    const input = el("input", {
      type: "number",
      min: "0",
      step: "1",
      value: current === undefined ? "" : String(current),
      placeholder: "off",
    });
    input.setAttribute("aria-label", `${meta.label} limit`);
    input.addEventListener("change", () => {
      const values = { ...tipPrefs.limits.values };
      const n = Number(input.value);
      if (input.value.trim() === "" || !Number.isFinite(n) || n < 0) {
        delete values[id];
        input.value = "";
      } else values[id] = n;
      tipPrefs = { ...tipPrefs, limits: { ...tipPrefs.limits, values } };
      save();
    });
    return el(
      "label",
      { className: "opt" },
      el("div", {}, `${meta.label}${meta.unit === "%" ? " %" : ""} above`),
      input,
    );
  });
  return section(
    "Your limits on the boards",
    el("p", {
      className: "note",
      textContent:
        "Board coins past any limit you fill in are dimmed or hidden, alerts included. Sends the board's addresses to TrenchScanner while on.",
    }),
    mode,
    ...rows,
  );
}

/** Rings: each model's and filter's own colour and effect. */
function signalSection(): HTMLElement {
  const choices = signalChoices(feed?.tokens ?? [], tipPrefs.signals);
  const save = () => void send({ type: "saveTooltip", prefs: tipPrefs });
  const put = (key: SignalKey, name: string, change: Partial<SignalStyle>) => {
    const next: SignalStyle = { ...tipPrefs.signals[key], ...change, name };
    if (next.effect === "none") delete next.effect;
    const signals = { ...tipPrefs.signals };
    if (next.color || next.effect) signals[key] = next;
    else delete signals[key];
    tipPrefs = { ...tipPrefs, signals };
  };
  const rows = choices.map(({ key, name, kind }) => {
    const style = tipPrefs.signals[key] ?? {};
    const base = colorsOf(tipPrefs)[kind];
    const color = el("input", { type: "color", value: style.color ?? base });
    color.setAttribute("aria-label", `${name}'s ring colour`);
    color.addEventListener("change", () => {
      put(key, name, { color: color.value });
      save();
    });
    const effect = el(
      "select",
      {},
      ...RING_EFFECTS.map((fx) =>
        el("option", {
          value: fx,
          textContent: EFFECT_LABELS[fx],
          selected: fx === (style.effect ?? "none"),
        }),
      ),
    );
    effect.setAttribute("aria-label", `${name}'s ring effect`);
    effect.addEventListener("change", () => {
      put(key, name, { effect: effect.value as RingEffect });
      save();
    });
    const reset = el("button", { className: "link", textContent: "Reset" });
    reset.addEventListener("click", () => {
      const signals = { ...tipPrefs.signals };
      delete signals[key];
      tipPrefs = { ...tipPrefs, signals };
      color.value = base;
      effect.value = "none";
      save();
    });
    return el(
      "div",
      { className: "signal" },
      color,
      el("span", { className: "name", textContent: `${kind === "model" ? "Model" : "Filter"} · ${name}` }),
      effect,
      reset,
    );
  });
  return section(
    "Each model and filter",
    el("p", {
      className: "note",
      textContent: rows.length
        ? "Its own ring colour and effect, here and on the boards. Models and filters show once one is in your feed."
        : "Models and filters show here once one of them is in your feed.",
    }),
    ...rows,
  );
}

/** The panel's own accents follow the reader's colours: its cards wear the same rings and flags. */
function applyColors(): void {
  const colors = colorsOf(tipPrefs);
  const root = document.documentElement.style;
  root.setProperty("--model", colors.model);
  root.setProperty("--filter", colors.filter);
  root.setProperty("--risk", colors.risk);
  root.setProperty("--ok", colors.ok);
  root.setProperty("--mid", colors.mid);
  root.setProperty("--hi", colors.hi);
}

/** Rings: every colour the overlay draws with, each a colour picker. */
function colorSection(): HTMLElement {
  const save = () => {
    applyColors();
    void send({ type: "saveTooltip", prefs: tipPrefs });
  };
  const inputs = COLOR_KEYS.map((key) => {
    const input = el("input", { type: "color", value: colorsOf(tipPrefs)[key] });
    input.setAttribute("aria-label", COLOR_LABELS[key]);
    // The panel follows the picker as it moves; the pages get the colour once it is picked.
    input.addEventListener("input", () => {
      tipPrefs = { ...tipPrefs, colors: { ...tipPrefs.colors, [key]: input.value } };
      applyColors();
    });
    input.addEventListener("change", save);
    return {
      key,
      input,
      row: el("label", { className: "colorline" }, input, el("span", { textContent: COLOR_LABELS[key] })),
    };
  });
  const reset = el("button", { className: "link", textContent: "Reset colours" });
  reset.addEventListener("click", () => {
    tipPrefs = { ...tipPrefs, colors: {} };
    for (const { key, input } of inputs) input.value = DEFAULT_COLORS[key];
    save();
  });
  return section(
    "Colours",
    el("p", {
      className: "note",
      textContent: "For the rings, pills and tooltip on the boards, and the matching accents here.",
    }),
    el("div", { className: "colors" }, ...inputs.map((i) => i.row)),
    reset,
  );
}

function draw(): void {
  if (!status?.connected) {
    pruneMaps(new Set());
    renderDisconnected();
    return;
  }
  // Settings shows no map: none stays followed behind it.
  if (view === "settings") pruneMaps(new Set());
  // Either answer may be the first to see a refused key.
  const refused = status.problem === "refused" || feed?.problem === "refused";
  account.textContent = refused ? "Reconnect needed" : `Connected · ${status.wallet ?? ""}`;
  account.className = refused ? "account warn" : "account on";
  const settings = status.settings;
  const body =
    view === "alerts"
      ? alertsView(settings)
      : view === "chance"
        ? chanceView(settings)
        : view === "buddy"
          ? buddyView(settings)
          : view === "coin"
            ? coinView(settings)
            : settingsView(settings);
  app.replaceChildren(tabs(), ...body);
}

/** The latest poll: an older one still reading when another starts schedules nothing. */
let pollRun = 0;

async function poll(): Promise<void> {
  // A tab click or the panel shown again can start a poll while one is reading. Both used to
  // schedule the next, and while reads took longer than POLL_MS the two loops never merged again
  // (chart audit 2026-10-29). Only the latest run schedules.
  const run = ++pollRun;
  window.clearTimeout(pollTimer);
  if (document.visibilityState === "visible" && status?.connected) {
    // Status too: settings saved from another browser, or a key refused since the last poll.
    const wantBuddy = view === "buddy" && Date.now() - buddyReadAt >= BUDDY_POLL_MS;
    if (wantBuddy) buddyReadAt = Date.now();
    const [nextStatus, nextFeed, nextBuddy, nextChance] = await Promise.all([
      send<Status>({ type: "status" }),
      view === "alerts" || !feed ? send<FeedAnswer>({ type: "feed" }) : Promise.resolve(null),
      wantBuddy ? send<BuddyRead>({ type: "buddy" }) : Promise.resolve(null),
      view === "chance" ? send<ChanceAnswer>({ type: "chance" }) : Promise.resolve(null),
    ]);
    status = nextStatus ?? status;
    feed = nextFeed ?? feed;
    buddy = nextBuddy ?? buddy;
    chanceList = nextChance ?? chanceList;
    // Settings edits redraw only when left, so an input in focus isn't replaced under the cursor;
    // the lookup redraws on its own reads.
    if (view !== "settings" && view !== "coin") draw();
  }
  if (run !== pollRun) return;
  pollTimer = window.setTimeout(() => void poll(), POLL_MS);
}

async function refresh(): Promise<void> {
  status = await send<Status>({ type: "status" });
  // Trade Buddy's last answer draws at once, and a fresh read starts now, so the tab is ready
  // before it is opened.
  if (status?.connected) {
    buddy ??= await send<BuddyRead>({ type: "buddy", cached: true });
    if (!buddy?.buddy) buddy = null;
    buddyReadAt = Date.now();
    void send<BuddyRead>({ type: "buddy" }).then((next) => {
      if (!next) return;
      buddy = next;
      if (view === "buddy") draw();
    });
  }
  tipPrefs = cleanTooltip(await send<TooltipPrefs>({ type: "tooltip" }));
  const mode = await send<OpenAs | null>({ type: "openAs" });
  if (mode === "sidebar" || mode === "popout") openAs = mode;
  applyColors();
  // A page's Look up opened the panel: it opens on that coin.
  // A tab alone in its window keeps to that tab: only the panel or Look up's own window takes it.
  const takesCoin = solo === null || solo === "coin";
  const pending = status?.connected && takesCoin ? await send<string | null>({ type: "pendingCoin" }) : null;
  if (pending && isMintAddress(pending)) {
    view = "coin";
    void lookUp(pending);
  }
  draw();
  if (status?.connected) await poll();
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void poll();
});

// TrenchScanner's Settings handed over a key while the panel was open.
chrome.runtime.onMessage.addListener((message: unknown, sender) => {
  if (sender.id !== chrome.runtime.id) return;
  // The account's saved choices arrived (another browser, or a reinstall): drawn unless being edited.
  if ((message as { type?: unknown } | null)?.type === "lookChanged") {
    void send<TooltipPrefs>({ type: "tooltip" }).then((prefs) => {
      tipPrefs = cleanTooltip(prefs);
      applyColors();
      if (view !== "settings" && view !== "coin") draw();
    });
  }
  // A page's Look up while the panel is open.
  const m = message as { type?: unknown; mint?: unknown } | null;
  if (
    m?.type === "openCoin" &&
    typeof m.mint === "string" &&
    isMintAddress(m.mint) &&
    status?.connected &&
    (solo === null || solo === "coin")
  ) {
    void send({ type: "pendingCoin" });
    view = "coin";
    void lookUp(m.mint);
  }
  if ((message as { type?: unknown } | null)?.type === "connected") {
    view = solo ?? "alerts";
    feed = null;
    buddy = null;
    seen = null;
    pruneMaps(new Set());
    void refresh();
  }
});

/** The header's sidebar / window switch. */
function swapButton(): HTMLButtonElement {
  const label = popout ? "Dock to the sidebar" : "Pop out into a window";
  const button = el("button", {
    type: "button",
    className: "swap",
    title: label,
    textContent: popout ? "⇥" : "⧉",
  });
  button.setAttribute("aria-label", label);
  button.addEventListener("click", () => {
    if (popout) {
      // Opened before anything is awaited, while the click still counts as one.
      if (dockWindow !== undefined)
        void chrome.sidePanel.open({ windowId: dockWindow }).catch(() => undefined);
      void send({ type: "openAs", mode: "sidebar" }).finally(() => window.close());
      return;
    }
    void send({ type: "openAs", mode: "popout" })
      .then(() => send({ type: "popout" }))
      .finally(() => window.close());
  });
  return button;
}
// A tab's own window has no sidebar to swap with.
if (!solo) account.after(swapButton());

void refresh();
