import { isAdminHash } from "./adminNav";

/** The dashboard's tabs, and the code-split chunks behind them. */
export type Tab =
  | "live"
  | "model"
  | "lighthouse"
  | "newpairs"
  | "filters"
  | "utilities"
  | "portfolio"
  | "settings"
  | "admin"
  | "fdsa"
  | "simulator"
  | "hackathon"
  | "tradingmodels"
  | "connect"
  | "agentkit";

/**
 * #login: the signed-out sign-in page (user ask 2026-12-09), apart from the home page at the bare
 * address. Not a tab: signed in it reads as the Live tab, and a wallet without access is sent on to
 * subscribe whatever the address says.
 */
export const LOGIN_HASH = "login";

export function isLoginHash(): boolean {
  return window.location.hash.replace("#", "") === LOGIN_HASH;
}

export function tabFromHash(): Tab {
  const h = window.location.hash.replace("#", "");
  // The coin simulator's own page (user ask 2026-12-05), opened from Utilities. Its link carries
  // the knobs moved after a "?" (simulator.ts simHash).
  if (h === "simulator" || h.startsWith("simulator?")) return "simulator";
  // The Long Tail hackathon page (user ask 2026-12-06): Overhang's one home, opened by its link,
  // with no tab-bar entry. The link carries the coin being read after a "?" (overhangView.ts).
  if (h === "hackathon" || h.startsWith("hackathon?")) return "hackathon";
  // The Trading Models page (user ask 2026-12-09): the entry and exit models, view-only, opened from
  // any Profit figure's link, with no tab-bar entry.
  if (h === "tradingmodels") return "tradingmodels";
  // Connecting an AI app (claude.ai, ChatGPT) to the MCP server (Agentic Trading, 2026-12-09): the
  // OAuth authorize endpoint sends the browser here with the request's id after a "?".
  if (h.startsWith("connect?")) return "connect";
  // The Agent Kit (Agentic Trading phase 3, 2026-12-09): connecting your own AI agent, opened from
  // Settings, with no tab-bar entry.
  if (h === "agentkit") return "agentkit";
  // Top filters used to be its own tab; it is a card on the Filters tab now, so old links land there.
  if (h === "top") return "filters";
  // The trading bot was its own tab; it is a section of Admin now. A section lives at #admin/<id>.
  if (isAdminHash(h)) return "admin";
  // The Stream was its own tab; it is Scope's Stream switch on the Live tab now (user ask 2026-10-18).
  return h === "model" ||
    h === "lighthouse" ||
    // New Pairs, its own tab since 2026-12-11 (user ask: the consolidation finder, mock-up A "Desk")
    h === "newpairs" ||
    h === "filters" ||
    h === "utilities" ||
    h === "portfolio" ||
    h === "settings" ||
    h === "admin" ||
    // FDSA, the AI desk's page for readers (user ask 2026-11-01): reachable by typing #fdsa, with
    // no header link, nav entry or warm-up naming it. Its controls are Admin > FDSA.
    h === "fdsa"
    ? h
    : "live";
}

/** The OAuth request id in #connect?request=<id> (32 base64url characters), or null. */
export function connectRequestId(hash: string): string | null {
  const query = hash.replace(/^#/, "").split("?")[1] ?? "";
  const id = new URLSearchParams(query).get("request");
  return id && /^[A-Za-z0-9_-]{32}$/.test(id) ? id : null;
}

/**
 * The tab actually shown for the one asked for: #admin without an admin wallet, and
 * #portfolio without Pro Mode, read as the Live tab, so a tab is always the highlighted one and a
 * hidden tab is never drawn for anyone it isn't for (its API refuses them too).
 */
export function resolveTab(wanted: Tab, who: { isAdmin: boolean; portfolioOn: boolean }): Tab {
  if (wanted === "admin" && !who.isAdmin) return "live";
  if (wanted === "portfolio" && !who.portfolioOn) return "live";
  return wanted;
}

type ModelTabModule = typeof import("./tabs/TeamTab");
type LighthouseTabModule = typeof import("./tabs/LighthouseTab");
type NewPairsTabModule = typeof import("./tabs/NewPairs");
type FiltersTabModule = typeof import("./tabs/FiltersTab");
type SettingsTabModule = typeof import("./tabs/SettingsTab");
type AdminTabModule = typeof import("./tabs/AdminTab");
type FdsaTabModule = typeof import("./tabs/FdsaTab");
type SimulatorTabModule = typeof import("./tabs/SimulatorTab");
type HackathonTabModule = typeof import("./tabs/HackathonTab");
type TradingModelsTabModule = typeof import("./tabs/TradingModelsTab");
type ConnectTabModule = typeof import("./tabs/ConnectTab");
type AgentKitTabModule = typeof import("./tabs/AgentKitTab");
type SignInModule = typeof import("./components/Landing");

/**
 * Chunks already downloaded. React.lazy suspends on its first render even when the chunk is in
 * the browser, which flashed the loading logo on every first open of a warmed tab; App renders
 * these directly instead once they are here.
 */
export const loaded: {
  model?: ModelTabModule;
  lighthouse?: LighthouseTabModule;
  newpairs?: NewPairsTabModule;
  filters?: FiltersTabModule;
  settings?: SettingsTabModule;
  admin?: AdminTabModule;
  fdsa?: FdsaTabModule;
  simulator?: SimulatorTabModule;
  hackathon?: HackathonTabModule;
  tradingmodels?: TradingModelsTabModule;
  connect?: ConnectTabModule;
  agentkit?: AgentKitTabModule;
  /**
   * The sign-in page. index.html starts its code with the page's on a first visit, so it is
   * usually here before the session check says "signed out"; rendered through React.lazy it still
   * showed the loading logo first, and React holds a lazy reveal for its 300 ms throttle.
   */
  signin?: SignInModule;
} = {};

export const loadModelTab = () => import("./tabs/TeamTab").then((m) => (loaded.model = m));
export const loadLighthouseTab = () => import("./tabs/LighthouseTab").then((m) => (loaded.lighthouse = m));
export const loadNewPairsTab = () => import("./tabs/NewPairs").then((m) => (loaded.newpairs = m));
export const loadFiltersTab = () => import("./tabs/FiltersTab").then((m) => (loaded.filters = m));
export const loadSettingsTab = () => import("./tabs/SettingsTab").then((m) => (loaded.settings = m));
export const loadAdminTab = () => import("./tabs/AdminTab").then((m) => (loaded.admin = m));
/** Loaded only when someone opens #fdsa: never warmed, so its chunk stays off everyone else's wire. */
export const loadFdsaTab = () => import("./tabs/FdsaTab").then((m) => (loaded.fdsa = m));
/** Loaded when someone opens #simulator (from Utilities): never warmed. */
export const loadSimulatorTab = () => import("./tabs/SimulatorTab").then((m) => (loaded.simulator = m));
/** Loaded when someone opens #hackathon: never warmed. */
export const loadHackathonTab = () => import("./tabs/HackathonTab").then((m) => (loaded.hackathon = m));
/** Loaded when someone opens #tradingmodels (the model detail's Profit note links it): never warmed. */
export const loadTradingModelsTab = () =>
  import("./tabs/TradingModelsTab").then((m) => (loaded.tradingmodels = m));
/** Loaded when an AI app's sign-in sends someone to #connect: never warmed. */
export const loadConnectTab = () => import("./tabs/ConnectTab").then((m) => (loaded.connect = m));
/** Loaded when someone opens #agentkit (from Settings): never warmed. */
export const loadAgentKitTab = () => import("./tabs/AgentKitTab").then((m) => (loaded.agentkit = m));
export const loadSignIn = () => import("./components/Landing").then((m) => (loaded.signin = m));

/**
 * The browser's IANA zone, for the reports that bucket by the reader's clock (the Lighthouse's
 * hour-of-day chart, the Model tab's Week chart); empty when it can't say (the API reads UTC).
 */
export function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  } catch {
    return "";
  }
}

/**
 * The Lighthouse's path for a window (`base` is /curated or /guest). Built here, in the main
 * bundle, so the warm-up below asks for exactly what the tab's Right now will (index.html builds
 * the same path for the boot prefetch).
 */
export const lighthousePath = (base: string, days: number) => {
  const tz = browserTimeZone();
  return `${base}/lighthouse?days=${days}${tz ? `&tz=${encodeURIComponent(tz)}` : ""}`;
};

/** The Lighthouse's hour-of-day clock over the last `days` (0: all kept), in the reader's zone. */
export const lighthouseHoursPath = (base: string, days: number) => {
  const tz = browserTimeZone();
  return `${base}/lighthouse/hours?days=${days}${tz ? `&tz=${encodeURIComponent(tz)}` : ""}`;
};

/** The Model tab's Week chart: the learning curve with its days in the reader's zone. */
export const learningPath = (base: string, days: number) => {
  const tz = browserTimeZone();
  return `${base}/insights/learning?days=${days}${tz ? `&tz=${encodeURIComponent(tz)}` : ""}`;
};

/**
 * The GETs each tab makes on mount (index.html keeps its own copy for the boot prefetch). Warming
 * these in the background lets a tab paint its data the moment it opens, then refresh.
 */
export const TAB_DATA: Record<Tab, string[]> = {
  live: [
    "/matches?page=1&includeCurated=saved",
    "/matches/stats?hours=24",
    "/curated/stats",
    "/curated/models?days=30",
  ],
  model: ["/curated/insights?days=7", "/curated/models?days=7"],
  lighthouse: [
    "/curated/lighthouse/history?days=30&bucket=day&dimension=category",
    lighthousePath("/curated", 1),
    "/curated/lighthouse/screen?days=1",
    lighthouseHoursPath("/curated", 0),
  ],
  filters: [
    "/filters",
    "/config",
    "/filters/leaderboard",
    "/settings",
    "/curated/models?days=30",
    "/telegram",
  ],
  newpairs: ["/new-pairs?window=7d&view=base"],
  utilities: ["/utilities"],
  // Nothing warmed: its holdings are a chain read, made only when the tab opens.
  portfolio: [],
  settings: ["/settings"],
  // Nothing warmed: only admin wallets can read /admin, and everyone's session runs this warm-up.
  admin: [],
  // Nothing warmed: unlinked, so almost no session ever opens it (user ask 2026-11-01).
  fdsa: [],
  // Nothing warmed: opened from a link on Utilities.
  simulator: [],
  // Nothing warmed: opened by its own link, and its reads are the page's alone.
  hackathon: [],
  // Nothing warmed: opened from a Profit figure's link.
  tradingmodels: [],
  // Nothing warmed: opened by an AI app's sign-in link.
  connect: [],
  // Nothing warmed: static setup text, opened from Settings.
  agentkit: [],
};
