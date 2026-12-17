import { usdShort } from "./shared/format";
import { alertNotice, panelAlerts } from "./shared/alerts";
import { api, ApiError, type SavedLook } from "./shared/api";
import { isMintAddress } from "./shared/mint";
import { DEFAULT_SETTINGS } from "./shared/settings";
import {
  cleanTooltip,
  colorsOf,
  MAX_SNOOZE_MS,
  RUN_LEVELS,
  snoozed,
  type TooltipPrefs,
} from "./shared/tooltip";
import { firstAlert } from "./shared/verdict";
import { siteUrl, tradeWindowUrl, trenchUrl } from "./panel/card";
import { hitWords, liveCoins, noteView, readCoins, shownCoins } from "./shared/chance";
import { chanceTarget, claimToast, type PageState, type ToastClaims } from "./shared/toastClaims";
import type {
  ChanceAnswer,
  ChanceCoin,
  ContentRequest,
  LookupAnswer,
  BubbleAnswer,
  BuddyAnswer,
  BuddyRead,
  CoinAnswer,
  FeedAnswer,
  OpenAs,
  PanelTab,
  OverlaySettings,
  OverlayToken,
  PanelRequest,
  Problem,
  Site,
  OverlayBubbleTotals,
  OverlayMiniMap,
  OverlaySafety,
  SafetyAnswer,
  StatsAnswer,
  Status,
  WindowSetup,
} from "./shared/types";
import { PANEL_TABS } from "./shared/types";

/**
 * The service worker: the only part that holds the key or touches the network, and only
 * api.trenchscanner.app. Only the extension's own side panel is answered.
 *
 * No host permissions at all (the API allows its calls by CORS), no tabs, scripting or cookies.
 * Since 0.4.0 a content script rings alerts on Axiom, Terminal and GMGN (README "Rings"); it holds
 * no key and is answered from the panel's feed (handleContent). Since 0.10.0 there is one build,
 * the store's included (user ask 2026-12-08), so both are always answered. The panel lists the
 * reader's alerts and opens a token on a site as an ordinary link.
 *
 * TrenchScanner's own site (and only it: manifest externally_connectable, checked again here) may
 * ask whether the extension is installed and hand it a new key, so connecting needs no copy-paste.
 */

const KEY_SHAPE = /^tsx_[A-Za-z0-9_-]{43}$/;
/** The pages that may hand over a key (manifest externally_connectable lists the same). */
const WEB_ORIGINS = new Set(["https://trenchscanner.app", "https://www.trenchscanner.app"]);
/** The account's settings are re-read this often, so a change from another browser arrives. */
const SETTINGS_REFRESH_MS = 5 * 60_000;

interface Stored {
  key?: string;
  wallet?: string;
  settings?: OverlaySettings;
  aiReviews?: boolean;
  pro?: boolean;
  /**
   * The API refused the key (revoked, signing out of TrenchScanner revokes every key, or the
   * subscription ended). Kept in storage, not only in memory, so the site's ping still says
   * "not connected" after the worker restarts and Settings offers to connect again.
   */
  refused?: boolean;
}

let problem: Problem = null;
/**
 * The feed's own last outcome (extension bug scan 2026-12-16). `problem` is shared by every read,
 * so a Trade Buddy or bubble map read that failed told the ring pages and the on-page alerts the
 * feed was offline, and the alerts went quiet until the next feed read, though the feed was fine.
 */
let feedProblem: Problem = null;
let settingsReadAt = 0;
let lastTokens: OverlayToken[] = [];
let lastBuddy: BuddyAnswer | null = null;
let feedReadAt = 0;
/** The ring pages' tabs, told when the settings change. */
const ringTabs = new Set<number>();
/** How long a ring page's answers reuse the last feed read (the panel polls every 5 s). */
const RING_FEED_MS = 10_000;
/**
 * Up to this old, a ring page is answered from the last feed read at once while a fresh read runs
 * behind it, so a scroll never waits on the network (user ask 2026-10-26); the next ask gets it.
 */
const RING_STALE_MS = 120_000;
let feedInFlight: Promise<FeedAnswer> | null = null;
/**
 * Bumped whenever the account changes (forgetAccount: connect or disconnect). A read that went
 * out with the last account's key and lands after the change is dropped (extension audit
 * 2026-12-17): its coins, Trade Buddy or settings were written in over the new account's, and its
 * 401 marked the new key refused, which stopped the pills and the safety screen until a feed read
 * came back fine.
 */
let accountEpoch = 0;

/** The feed for a ring page: the last read while fresh, or stale with a read started behind it. */
async function ringFeed(): Promise<FeedAnswer> {
  const age = Date.now() - feedReadAt;
  if (age < RING_FEED_MS) return { tokens: lastTokens, problem: feedProblem };
  feedInFlight ??= feed().finally(() => (feedInFlight = null));
  if (feedReadAt > 0 && age < RING_STALE_MS) return { tokens: lastTokens, problem: feedProblem };
  return feedInFlight;
}
/** A tooltip's map totals are reused this long (a scan lands every few minutes at most). */
const TOTALS_MS = 60_000;
const totalsCache = new Map<string, { at: number; totals: OverlayBubbleTotals | null }>();
/** A coin's safety verdict is reused this long across tabs (the API's own cache is 20 s). */
const SAFETY_MS = 15_000;
const safetyCache = new Map<string, { at: number; verdict: OverlaySafety | null }>();

/**
 * The display choices (tooltip, pills, colours, toasts, safety screen, holder markers, each
 * model's ring) are kept with the account too, so a reinstall or another browser gets them back
 * (user ask 2026-10-25). The newer of this browser's and the account's wins, by when each was
 * saved: a fresh install has none of its own, so it takes the account's; an account with none yet
 * gets this browser's.
 */
async function syncLook(key: string, remote: SavedLook | null | undefined): Promise<void> {
  const { tooltip, tooltipSavedAt } = (await chrome.storage.local.get(["tooltip", "tooltipSavedAt"])) as {
    tooltip?: unknown;
    tooltipSavedAt?: number;
  };
  const local = typeof tooltipSavedAt === "number" ? tooltipSavedAt : 0;
  const theirs = remote && typeof remote.savedAt === "number" ? remote.savedAt : 0;
  if (remote && theirs > local) {
    const prefs = cleanTooltip(remote.prefs);
    await chrome.storage.local.set({ tooltip: prefs, tooltipSavedAt: theirs });
    setAlertsAlarm(prefs);
    tellRingTabs({ type: "tooltipChanged", prefs });
    void chrome.runtime.sendMessage({ type: "lookChanged" }).catch(() => undefined);
  } else if (tooltip !== undefined && (local > theirs || !remote)) {
    // Choices made before 0.7.1 carry no time: they are saved as of now.
    const savedAt = local || Date.now();
    if (!local) await chrome.storage.local.set({ tooltipSavedAt: savedAt });
    await api.saveLook(key, { savedAt, prefs: cleanTooltip(tooltip) }).catch(() => undefined);
  }
}

/** Saves the display choices here and with the account, and tells every tab and the panel. */
async function saveTooltip(raw: unknown): Promise<TooltipPrefs> {
  const prefs = cleanTooltip(raw);
  const savedAt = Date.now();
  await chrome.storage.local.set({ tooltip: prefs, tooltipSavedAt: savedAt });
  setAlertsAlarm(prefs);
  tellRingTabs({ type: "tooltipChanged", prefs });
  // The icon's count follows the options at once (its switch, the unsafe coins left out).
  void noteAlerts(lastTokens);
  const { key, refused } = await stored();
  if (key && !refused) void api.saveLook(key, { savedAt, prefs }).catch(() => undefined);
  return prefs;
}

/**
 * Snoozes a coin (user ask 2026-10-27): no ring, pill, card, toast or notification for it until it
 * wakes; 0 minutes wakes it now. From a tooltip's button or a panel card.
 */
async function snooze(mint: unknown, minutes: unknown): Promise<void> {
  if (typeof mint !== "string" || !isMintAddress(mint)) return;
  const ms = typeof minutes === "number" && Number.isFinite(minutes) ? minutes * 60_000 : 0;
  const prefs = await tooltipPrefs();
  const next = { ...prefs.snoozed };
  if (ms > 0) next[mint] = Date.now() + Math.min(ms, MAX_SNOOZE_MS);
  else delete next[mint];
  await saveTooltip({ ...prefs, snoozed: next });
  void chrome.runtime.sendMessage({ type: "lookChanged" }).catch(() => undefined);
}

async function tooltipPrefs(): Promise<TooltipPrefs> {
  const { tooltip } = await chrome.storage.local.get("tooltip");
  return cleanTooltip(tooltip);
}

function tellRingTabs(message: object): void {
  for (const tabId of ringTabs)
    void chrome.tabs.sendMessage(tabId, message).catch(() => ringTabs.delete(tabId));
}

/**
 * Alert toasts' claims (shared/toastClaims.ts): the first tab to claim a coin's toast shows it, and
 * no other. Kept in session storage so a worker that sleeps and wakes still knows; one at a time,
 * so two tabs asking together can't both be granted.
 */
let toastClaims: Promise<ToastClaims> | null = null;
let claimWork: Promise<unknown> = Promise.resolve();

function claimToastFor(key: unknown): Promise<boolean> {
  if (typeof key !== "string" || key.length > 100) return Promise.resolve(false);
  const run = claimWork.then(async () => {
    toastClaims ??= chrome.storage.session
      .get("toastClaims")
      .then((got) =>
        got.toastClaims && typeof got.toastClaims === "object" ? (got.toastClaims as ToastClaims) : {},
      )
      .catch(() => ({}));
    const { granted, claims } = claimToast(await toastClaims, key, Date.now());
    toastClaims = Promise.resolve(claims);
    if (granted) await chrome.storage.session.set({ toastClaims: claims }).catch(() => undefined);
    return granted;
  });
  claimWork = run.catch(() => undefined);
  return run.catch(() => false);
}

/** What each open ring tab shows, asked when a Second Chance coin moves; a tab that can't say is left out. */
async function pageStates(): Promise<PageState[]> {
  const asked = [...ringTabs].map(async (tabId): Promise<PageState | null> => {
    const answer = await Promise.race([
      chrome.tabs.sendMessage(tabId, { type: "pageState" }).catch(() => {
        ringTabs.delete(tabId);
        return null;
      }),
      new Promise<null>((r) => setTimeout(() => r(null), 1_000)),
    ]);
    const a = answer as { mint?: unknown; visible?: unknown; focused?: unknown } | null;
    if (!a || typeof a !== "object") return null;
    return {
      tabId,
      mint: typeof a.mint === "string" ? a.mint : null,
      visible: a.visible === true,
      focused: a.focused === true,
    };
  });
  return (await Promise.all(asked)).filter((s): s is PageState => s !== null);
}

/**
 * The toolbar icon (and its shortcut) opens the panel beside the page, or, chosen in Settings or
 * with the panel's pop-out button (user ask 2026-12-16), in a window of its own. Kept in this
 * browser. Chrome opens the side panel by itself on a click; for the window the click comes here.
 */
let openAs: OpenAs = "sidebar";
const openAsRead = chrome.storage.local
  .get("openAs")
  .then((got) => {
    openAs = got.openAs === "popout" ? "popout" : "sidebar";
  })
  .catch(() => undefined)
  .finally(applyOpenAs);

function applyOpenAs(): void {
  void chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: openAs === "sidebar" })
    .catch(() => undefined);
}

async function setOpenAs(mode: OpenAs | undefined): Promise<OpenAs> {
  await openAsRead;
  if (mode === "sidebar" || mode === "popout") {
    openAs = mode;
    await chrome.storage.local.set({ openAs: mode });
    applyOpenAs();
  }
  return openAs;
}

/**
 * The panel's window, or one tab's alone (user ask 2026-12-17): brought forward when open, else
 * opened. One window per tab, and one for the whole panel; their ids are kept for the session.
 */
const POPOUT_SIZE = { width: 420, height: 780 };
const TAB_SIZES: Record<PanelTab, { width: number; height: number }> = {
  alerts: { width: 400, height: 760 },
  chance: { width: 400, height: 680 },
  buddy: { width: 420, height: 760 },
  coin: { width: 460, height: 780 },
  settings: { width: 400, height: 720 },
};
async function openPopout(tab?: unknown): Promise<void> {
  const solo = PANEL_TABS.find((t) => t === tab) ?? null;
  const slot = solo ?? "panel";
  const { popouts } = await chrome.storage.session.get("popouts");
  const ids: Record<string, number> =
    popouts && typeof popouts === "object" ? { ...(popouts as Record<string, number>) } : {};
  const known = ids[slot];
  if (typeof known === "number") {
    const open = await chrome.windows.get(known).catch(() => null);
    if (open) {
      await chrome.windows.update(known, { focused: true }).catch(() => undefined);
      return;
    }
  }
  const made = await chrome.windows
    .create({
      url: chrome.runtime.getURL(solo ? `panel.html?popout=1&tab=${solo}` : "panel.html?popout=1"),
      type: "popup",
      focused: true,
      ...(solo ? TAB_SIZES[solo] : POPOUT_SIZE),
    })
    .catch(() => undefined);
  if (made?.id !== undefined) await chrome.storage.session.set({ popouts: { ...ids, [slot]: made.id } });
}

// Fires only while the side panel doesn't open on the click, so only in popout mode.
chrome.action.onClicked.addListener(() => void openPopout());

async function stored(): Promise<Stored> {
  return (await chrome.storage.local.get([
    "key",
    "wallet",
    "settings",
    "aiReviews",
    "pro",
    "refused",
  ])) as Stored;
}

async function currentSettings(): Promise<OverlaySettings> {
  const { key, settings } = await stored();
  if (key && Date.now() - settingsReadAt >= SETTINGS_REFRESH_MS) {
    settingsReadAt = Date.now();
    const epoch = accountEpoch;
    void api
      .me(key)
      .then(async (me) => {
        if (epoch !== accountEpoch) return;
        await chrome.storage.local.set({
          wallet: me.wallet,
          settings: me.settings,
          aiReviews: me.aiReviews === true,
          pro: me.pro === true,
        });
        await syncLook(key, me.look);
      })
      .catch((e: unknown) => noteFailure(e, epoch));
  }
  return settings ?? DEFAULT_SETTINGS;
}

/**
 * The API turned the key away: 401 for a key it doesn't know (or revoked), 403 for an account
 * whose access lapsed or an admin key past its 7 days. Every read of the reader's own data marks
 * either as refused, as the feed does; Look up's card, the pills, the safety screen, the mini maps
 * and Second Chance marked 401 alone (bug scan 2026-12-16), so a lapsed account read as offline.
 */
function isRefusal(e: unknown): e is ApiError {
  return e instanceof ApiError && (e.status === 401 || e.status === 403);
}

/** A failed read, unless it went out for an account since replaced (`epoch`, see accountEpoch). */
function noteFailure(e: unknown, epoch = accountEpoch): void {
  if (epoch !== accountEpoch) return;
  const refused = isRefusal(e);
  problem = refused ? "refused" : "offline";
  if (refused) void chrome.storage.local.set({ refused: true });
}

async function feed(): Promise<FeedAnswer> {
  const epoch = accountEpoch;
  const { key } = await stored();
  if (!key) return { tokens: [], problem: "disconnected" };
  try {
    const { tokens } = await api.feed(key);
    if (epoch !== accountEpoch) return { tokens: lastTokens, problem: feedProblem };
    lastTokens = tokens;
    feedReadAt = Date.now();
    problem = null;
    feedProblem = null;
    void chrome.storage.local.remove("refused");
    void noteAlerts(lastTokens);
  } catch (e) {
    if (epoch !== accountEpoch) return { tokens: lastTokens, problem: feedProblem };
    noteFailure(e);
    feedProblem = problem;
  }
  return { tokens: lastTokens, problem: feedProblem };
}

/**
 * New alerts while the panel is closed (user ask 2026-10-25): a Chrome notification for each, if
 * the reader turned them on, and the count of alerts the panel hasn't shown on the toolbar icon.
 * The feed is read once a minute for them (the "alerts" alarm), and only while one of them is on;
 * an open panel's reads count too. The alerts are the ones the panel lists (shared/alerts.ts).
 */
const NOTIFIED_MAX = 300;
/** At most this many notifications from one read; past it, one says how many came. */
const NOTIFY_AT_ONCE = 3;
let alertsWork: Promise<void> = Promise.resolve();

function noteAlerts(tokens: readonly OverlayToken[], read: readonly string[] = []): Promise<void> {
  alertsWork = alertsWork.then(() => checkAlerts(tokens, read)).catch(() => undefined);
  return alertsWork;
}

async function checkAlerts(tokens: readonly OverlayToken[], newlyRead: readonly string[]): Promise<void> {
  const prefs = await tooltipPrefs();
  const { key, aiReviews } = await stored();
  if (!key) return void chrome.action.setBadgeText({ text: "" });
  // Nothing read yet since the worker started: an empty list here is not the reader's feed.
  if (feedReadAt === 0) return;
  const saved = await currentSettings();
  // As the panel does: without the AI's verdicts, "only when the AI says buy" would hide every call.
  const settings = aiReviews ? saved : { ...saved, rings: { ...saved.rings, aiBuyOnly: false } };
  const listed = panelAlerts(tokens, settings, prefs.panel).map(({ token }) => token);
  const shown = listed.filter((t) => !snoozed(prefs, t.mint));
  await checkRuns(shown, prefs);
  const { alertsNotified, alertsRead } = (await chrome.storage.local.get([
    "alertsNotified",
    "alertsRead",
  ])) as {
    alertsNotified?: string[];
    alertsRead?: string[];
  };
  // The first read only marks what is already there.
  const notified = new Set(alertsNotified ?? shown.map((t) => t.mint));
  const read = new Set([...(alertsRead ?? shown.map((t) => t.mint)), ...newlyRead]);
  const fresh = shown.filter((t) => !notified.has(t.mint));
  if (prefs.panel.notify && fresh.length > 0) {
    for (const token of fresh.slice(0, NOTIFY_AT_ONCE)) {
      const { title, message } = alertNotice(token);
      chrome.notifications.create(`alert:${token.mint}`, {
        type: "basic",
        iconUrl: "icons/icon-128.png",
        title,
        message,
      });
    }
    if (fresh.length > NOTIFY_AT_ONCE)
      chrome.notifications.create("alerts:more", {
        type: "basic",
        iconUrl: "icons/icon-128.png",
        title: `${fresh.length - NOTIFY_AT_ONCE} more new alerts`,
        message: "Open the panel to see them all.",
      });
  }
  // A snoozed coin's alert is marked too, so it doesn't arrive as new when the snooze ends.
  for (const t of listed) notified.add(t.mint);
  const unread = shown.filter((t) => !read.has(t.mint)).length;
  await chrome.storage.local.set({
    alertsNotified: [...notified].slice(-NOTIFIED_MAX),
    alertsRead: [...read].slice(-NOTIFIED_MAX),
  });
  await chrome.action.setBadgeBackgroundColor({ color: colorsOf(prefs).model });
  await chrome.action.setBadgeText({
    text: prefs.panel.badge && unread > 0 ? String(Math.min(unread, 99)) : "",
  });
}

/**
 * Run alerts (user ask 2026-10-27): a notification when one of the reader's alerts reaches a
 * multiple of its alert's market cap (its peak counts, so a spike between reads isn't missed),
 * each level once per coin, and when it falls the reader's share below it, once. What is already
 * past a level when the option is turned on, or when the worker first sees the coin with it on,
 * is only marked.
 */
const RUNS_MAX = 300;
/** The leaderboard's win window: 2x within 15 minutes of the alert (before a -50% stop). */
const GRADE_WINDOW_MS = 15 * 60_000;

async function checkRuns(tokens: readonly OverlayToken[], prefs: TooltipPrefs): Promise<void> {
  const { runsNotified } = (await chrome.storage.local.get("runsNotified")) as {
    runsNotified?: Record<string, { level: number; dropped: boolean }>;
  };
  if (!prefs.runs.enabled) {
    if (runsNotified) await chrome.storage.local.remove("runsNotified");
    return;
  }
  const first = runsNotified === undefined;
  const marks = { ...(runsNotified ?? {}) };
  const levels = RUN_LEVELS.filter((l) => prefs.runs.levels[l]);
  for (const token of tokens) {
    const alert = firstAlert(token);
    const at = alert?.mcapUsd ?? null;
    const now = token.liveMcapUsd ?? token.stats?.marketCapUsd ?? null;
    if (at === null || at <= 0 || now === null) continue;
    const peaks = [...token.modelCalls, ...token.filterMatches].map((a) => a.peakMcapUsd ?? 0);
    const best = Math.max(now, ...peaks) / at;
    const reached = levels.filter((l) => best >= l).pop() ?? 0;
    const dropped = prefs.runs.dropPct > 0 && now <= at * (1 - prefs.runs.dropPct / 100);
    const mark = marks[token.mint];
    if (!mark) {
      // New to the list: what it already did is marked; a fresh alert sits near 1x anyway.
      marks[token.mint] = { level: reached, dropped };
      if (first) continue;
      if (reached === 0 && !dropped) continue;
    } else if (reached <= mark.level && (!dropped || mark.dropped)) continue;
    const coin = token.symbol ?? `${token.mint.slice(0, 4)}…${token.mint.slice(-4)}`;
    if (reached > (mark?.level ?? 0)) {
      // Worded as a peak, not a win (audit EX-8, user decision 2026-10-27): the leaderboard counts a
      // win only for 2x within 15 minutes of the alert and before a -50% stop, and a quarter of the
      // calls that peak 2x later are graded misses.
      const late = alert !== undefined && Date.now() - Date.parse(alert.at) > GRADE_WINDOW_MS;
      chrome.notifications.create(`alert:${token.mint}:run${reached}`, {
        type: "basic",
        iconUrl: "icons/icon-128.png",
        title: `${coin} peaked ${reached}x after its alert`,
        message: `Alerted at ${usdShort(at)}, ${now >= at * reached ? "now" : "peaked past"} ${usdShort(
          Math.max(now, at * reached),
        )}.${late ? " Over 15 minutes after the alert, so not a leaderboard win." : ""}`,
      });
    }
    if (dropped && !mark?.dropped) {
      chrome.notifications.create(`alert:${token.mint}:drop`, {
        type: "basic",
        iconUrl: "icons/icon-128.png",
        title: `${coin} is down ${Math.round((1 - now / at) * 100)}% from its alert`,
        message: `Alerted at ${usdShort(at)}, now ${usdShort(now)}.`,
      });
    }
    marks[token.mint] = { level: Math.max(reached, mark?.level ?? 0), dropped: dropped || !!mark?.dropped };
  }
  const kept = Object.entries(marks).slice(-RUNS_MAX);
  await chrome.storage.local.set({ runsNotified: Object.fromEntries(kept) });
}

/**
 * The once-a-minute alarm exists only while something reads on it: notifications, the icon's
 * count or run alerts (audit 2026-11-28, EX-25). It used to be created at every start and woke the
 * worker each minute with all three off, where the store listing says "only while one of them is
 * on". Set at start and whenever the options change.
 */
function setAlertsAlarm(prefs: TooltipPrefs): void {
  if (prefs.panel.notify || prefs.panel.badge || prefs.runs.enabled) {
    chrome.alarms.create("alerts", { periodInMinutes: 1 });
  } else {
    void chrome.alarms.clear("alerts");
  }
}
void tooltipPrefs().then(setAlertsAlarm, () => chrome.alarms.create("alerts", { periodInMinutes: 1 }));
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "chance") {
    void chanceStep(() => readChance());
    return;
  }
  if (alarm.name !== "alerts") return;
  void (async () => {
    const { panel, runs } = await tooltipPrefs();
    if (!panel.notify && !panel.badge && !runs.enabled) return;
    // An open panel read the feed moments ago.
    if (Date.now() - feedReadAt < 30_000) return;
    await feed();
  })();
});

// A notification opens its coin on TrenchScanner; the "more" one opens nothing (the panel can't
// be opened from here without a click on the page).
chrome.notifications.onClicked.addListener((id) => {
  chrome.notifications.clear(id);
  // A Second Chance move opens the coin where the reader viewed it.
  if (id.startsWith("chance:")) {
    const [, mint, , site] = id.split(":");
    if (mint && isMintAddress(mint) && (site === "axiom" || site === "terminal" || site === "gmgn"))
      void chrome.tabs.create({ url: siteUrl(site, mint) });
    return;
  }
  // A run alert's id carries its level after the mint.
  const mint = id.startsWith("alert:") ? id.slice("alert:".length).split(":")[0]! : null;
  if (mint && isMintAddress(mint)) void chrome.tabs.create({ url: trenchUrl(mint) });
});

/** Any coin by its address, for the panel's lookup: its card and its bubble map's top holders. */
async function coin(mint: unknown): Promise<CoinAnswer> {
  const { key } = await stored();
  if (!key) return { token: null, map: null, problem: "disconnected" };
  if (typeof mint !== "string" || !isMintAddress(mint)) return { token: null, map: null, problem: null };
  const epoch = accountEpoch;
  const [card, map] = await Promise.all([
    api.token(key, mint).then(
      ({ token }) => ({ token, failed: false, refused: false }),
      (e: unknown) => {
        if (isRefusal(e)) noteFailure(e, epoch);
        return { token: null, failed: true, refused: isRefusal(e) };
      },
    ),
    bubble(mint),
  ]);
  if (card.refused) return { token: null, map: map.map, problem: "refused" };
  const offline = card.failed && map.problem !== null && map.problem !== "untracked";
  return { token: card.token, map: map.map, problem: offline ? "offline" : null };
}

/** A coin's board stats are reused this long across tabs (the API's own cache is 20 s). */
const STATS_MS = 20_000;
const statsCache = new Map<string, { at: number; token: OverlayToken | null }>();

/**
 * Live board pills (user ask 2026-10-27): the coins the boards asked about lately, and the tab
 * that showed each. One held ask (POST /stats/wait) at a time names them; when the scanner writes
 * one's new snapshot the API answers at once, and its new numbers go straight to its tab. The
 * boards' own 30-second re-ask stays as the fallback.
 */
const BOARD_LIVE_MS = 90_000;
const BOARD_LIVE_MAX = 300;
const BOARD_LIVE_GAP_MS = 3_000;
const boardMints = new Map<string, { at: number; tabId: number | undefined }>();
let boardLive = false;

function startBoardLive(): void {
  if (boardLive) return;
  boardLive = true;
  void runBoardLive().finally(() => (boardLive = false));
}

async function runBoardLive(): Promise<void> {
  let failures = 0;
  for (;;) {
    const now = Date.now();
    for (const [mint, v] of boardMints) if (now - v.at > BOARD_LIVE_MS) boardMints.delete(mint);
    const prefs = await tooltipPrefs();
    const { key, refused } = await stored();
    if (
      boardMints.size === 0 ||
      !key ||
      refused ||
      (!prefs.boardStats.enabled && prefs.limits.mode === "off")
    )
      return;
    const mints = [...boardMints]
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, BOARD_LIVE_MAX)
      .map(([m]) => m);
    const asked = Date.now();
    const epoch = accountEpoch;
    try {
      const answer = await api.statsWait(key, mints);
      // The account changed while the wait was held: the next turn asks with the new key, if any.
      if (epoch !== accountEpoch) continue;
      failures = 0;
      if (statsCache.size > 5_000) statsCache.clear();
      const tokens: StatsAnswer["tokens"] = {};
      const at = Date.now();
      for (const [mint, got] of Object.entries(answer.tokens)) {
        const token: OverlayToken = { ...got, modelCalls: [], filterMatches: [], ai: null };
        statsCache.set(mint, { at, token });
        tokens[mint] = token;
      }
      const byTab = new Map<number, StatsAnswer["tokens"]>();
      for (const [mint, token] of Object.entries(tokens)) {
        const tabId = boardMints.get(mint)?.tabId;
        if (tabId === undefined) continue;
        byTab.set(tabId, { ...byTab.get(tabId), [mint]: token });
      }
      for (const [tabId, part] of byTab)
        void chrome.tabs.sendMessage(tabId, { type: "boardStats", tokens: part }).catch(() => undefined);
      // No wait could be held there: the boards' own re-ask carries on, and this tries later.
      if (!answer.pushed) await new Promise((r) => setTimeout(r, 30_000));
      // A busy board's coins change every moment: asks go 3 s apart at least.
      else await new Promise((r) => setTimeout(r, Math.max(0, BOARD_LIVE_GAP_MS - (Date.now() - asked))));
    } catch (e) {
      // An API without the route: the boards' own re-ask is all there is.
      if (e instanceof ApiError && (e.status === 404 || e.status === 401 || e.status === 403)) return;
      failures += 1;
      await new Promise((r) => setTimeout(r, Math.min(60_000, 2_000 * 2 ** failures)));
    }
  }
}

/**
 * The stats of the coins on a board, for the option that puts the ring's pill on every coin
 * TrenchScanner has numbers for (user ask 2026-10-26). Only while it is on: then, and only then,
 * the board's addresses go to TrenchScanner, and nowhere else.
 */
async function boardStats(mints: unknown, tabId?: number): Promise<StatsAnswer | null> {
  const prefs = await tooltipPrefs();
  if (!prefs.boardStats.enabled && prefs.limits.mode === "off") return null;
  const { key, refused } = await stored();
  if (!key || refused) return { tokens: {}, problem: "disconnected" };
  const asked = [...new Set(Array.isArray(mints) ? mints : [])]
    .filter((m): m is string => typeof m === "string" && isMintAddress(m))
    .slice(0, 100);
  const now = Date.now();
  for (const mint of asked) boardMints.set(mint, { at: now, tabId });
  startBoardLive();
  const tokens: StatsAnswer["tokens"] = {};
  const missing: string[] = [];
  for (const mint of asked) {
    const hit = statsCache.get(mint);
    if (hit && now - hit.at < STATS_MS) {
      if (hit.token) tokens[mint] = hit.token;
    } else missing.push(mint);
  }
  if (missing.length > 0) {
    const epoch = accountEpoch;
    try {
      const answer = await api.stats(key, missing);
      if (epoch !== accountEpoch) return { tokens: {}, problem: null };
      if (statsCache.size > 5_000) statsCache.clear();
      for (const mint of missing) {
        const got = answer.tokens[mint];
        const token: OverlayToken | null = got
          ? { ...got, modelCalls: [], filterMatches: [], ai: null }
          : null;
        statsCache.set(mint, { at: now, token });
        if (token) tokens[mint] = token;
      }
    } catch (e) {
      // An older API without the route: no pills.
      if (e instanceof ApiError && e.status === 404) return { tokens, problem: null };
      if (isRefusal(e)) noteFailure(e, epoch);
      return { tokens, problem: isRefusal(e) ? "refused" : "offline" };
    }
  }
  return { tokens, problem: null };
}

/**
 * The safety verdicts of the coins on a board, for the option that hides or marks the failing ones
 * (user ask 2026-10-25). Only while it is on: then, and only then, the board's addresses go to
 * TrenchScanner, and nowhere else.
 */
async function safety(mints: unknown): Promise<SafetyAnswer | null> {
  if ((await tooltipPrefs()).safety.mode === "off") return null;
  const { key, refused } = await stored();
  if (!key || refused) return { verdicts: {}, problem: "disconnected" };
  const asked = [...new Set(Array.isArray(mints) ? mints : [])]
    .filter((m): m is string => typeof m === "string" && isMintAddress(m))
    .slice(0, 100);
  const now = Date.now();
  const verdicts: SafetyAnswer["verdicts"] = {};
  const missing: string[] = [];
  for (const mint of asked) {
    const hit = safetyCache.get(mint);
    if (hit && now - hit.at < SAFETY_MS) {
      if (hit.verdict) verdicts[mint] = hit.verdict;
    } else missing.push(mint);
  }
  if (missing.length > 0) {
    const epoch = accountEpoch;
    try {
      const answer = await api.safety(key, missing);
      if (epoch !== accountEpoch) return { verdicts: {}, problem: null };
      if (safetyCache.size > 5_000) safetyCache.clear();
      for (const mint of missing) {
        const verdict = answer.verdicts[mint] ?? null;
        safetyCache.set(mint, { at: now, verdict });
        if (verdict) verdicts[mint] = verdict;
      }
    } catch (e) {
      // An older API without the route: nothing is hidden.
      if (e instanceof ApiError && e.status === 404) return { verdicts, problem: null };
      if (isRefusal(e)) noteFailure(e, epoch);
      return { verdicts, problem: isRefusal(e) ? "refused" : "offline" };
    }
  }
  return { verdicts, problem: null };
}

/** The answer the site map gets when its read could not be made (map/siteMap.ts). */
const NO_SITE = (status: number, error: string) => ({ status, body: JSON.stringify({ error }) });

/**
 * One API call of the site's own bubble map (map/siteMap.ts), made through the key: the API
 * replays it as the key's owner if it is one of the map's reads, and refuses anything else
 * (apps/api/src/extensionSite.ts). Status and body come back as the API sent them.
 */
async function site(
  request: Extract<PanelRequest, { type: "site" }>,
): Promise<{ status: number; body: string }> {
  // Registered before anything is awaited, so a cancel sent right after the read still finds it.
  const id = typeof request.id === "string" && request.id.length <= 64 ? request.id : null;
  const abort = new AbortController();
  if (id) siteCalls.set(id, abort);
  const epoch = accountEpoch;
  try {
    const { key, refused } = await stored();
    if (!key || refused) return NO_SITE(401, "disconnected");
    const { method, path, body } = request;
    if (typeof method !== "string" || typeof path !== "string" || !path.startsWith("/"))
      return NO_SITE(400, "bad_call");
    if (body !== null && typeof body !== "string") return NO_SITE(400, "bad_call");
    if (abort.signal.aborted) return NO_SITE(499, "cancelled");
    return await api.site(key, { method, path, body }, abort.signal);
  } catch (e) {
    if (abort.signal.aborted) return NO_SITE(499, "cancelled");
    if (!(e instanceof ApiError)) return NO_SITE(503, "offline");
    // A refused key is the panel's problem too; a refused call is only this map's.
    if (e.status === 401) noteFailure(e, epoch);
    return NO_SITE(e.status, e.message);
  } finally {
    if (id && siteCalls.get(id) === abort) siteCalls.delete(id);
  }
}

/**
 * The map reads in flight, by the id the map gave each (siteMap.ts), so a map that gives a read up
 * stops it at the API too: the API ends a held wait when its request closes (audit EX-10).
 */
const siteCalls = new Map<string, AbortController>();

/** Cancels the map read with this id, if it is still in flight. */
function cancelSite(id: unknown): { ok: boolean } {
  const abort = typeof id === "string" ? siteCalls.get(id) : undefined;
  abort?.abort();
  return { ok: abort !== undefined };
}

/**
 * The alert cards' mini bubble maps (extension redesign, user pick 2026-12-16). The open panel asks
 * on every poll for the coins it lists; each coin's map is kept MINI_MS, so the API is asked about
 * a coin once a minute at most, and only for the ones not kept. A failed ask answers what is kept.
 */
const MINI_MS = 60_000;
const MINI_MAX = 20;
const miniCache = new Map<string, { at: number; map: OverlayMiniMap | null }>();

/** An admin's pasted wallet, linked or unlinked; the next Trade Buddy read follows the change. */
async function buddyWallet(wallet: unknown, link: boolean): Promise<number | null> {
  const { key, refused } = await stored();
  if (!key || refused) return 401;
  if (typeof wallet !== "string" || !isMintAddress(wallet)) return 400;
  const epoch = accountEpoch;
  try {
    if (link) await api.buddyLink(key, wallet);
    else await api.buddyUnlink(key, wallet);
    lastBuddy = null;
    return null;
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 401) noteFailure(e, epoch);
      return e.status;
    }
    return 0;
  }
}

async function minimaps(mints: unknown): Promise<Record<string, OverlayMiniMap | null>> {
  const { key, refused } = await stored();
  if (!key || refused) return {};
  const asked = [...new Set(Array.isArray(mints) ? mints : [])]
    .filter((m): m is string => typeof m === "string" && isMintAddress(m))
    .slice(0, MINI_MAX);
  const now = Date.now();
  const out: Record<string, OverlayMiniMap | null> = {};
  const missing: string[] = [];
  for (const mint of asked) {
    const hit = miniCache.get(mint);
    if (hit) out[mint] = hit.map;
    if (!hit || now - hit.at >= MINI_MS) missing.push(mint);
  }
  if (missing.length === 0) return out;
  const epoch = accountEpoch;
  try {
    const { maps } = await api.minimaps(key, missing);
    if (epoch !== accountEpoch) return {};
    if (miniCache.size > 500) miniCache.clear();
    for (const mint of missing) {
      const map = maps[mint] ?? null;
      miniCache.set(mint, { at: now, map });
      out[mint] = map;
    }
  } catch (e) {
    if (epoch !== accountEpoch) return {};
    if (isRefusal(e)) noteFailure(e);
    // Asked again in 15 s (a minute when the API has no such route yet), not on every poll; what
    // was kept is still shown.
    const at = e instanceof ApiError && e.status === 404 ? now : now - MINI_MS + 15_000;
    for (const mint of missing) miniCache.set(mint, { at, map: miniCache.get(mint)?.map ?? null });
  }
  return out;
}

/**
 * Second Chance (user ask 2026-12-16): the coin pages the reader opens on Axiom, Terminal and GMGN
 * are followed for their window (shared/chance.ts), their market caps read from TrenchScanner
 * (/stats, the coins it tracks), and a move to a chosen multiple since the first look brings a
 * toast on the open page and a notification. The list is kept in this browser only. Reads go out
 * at most every CHANCE_READ_MS: while a ring page shows (it says which coin it has open every few
 * seconds), while the panel's Second Chance tab is open, and once a minute on the alarm.
 */
const CHANCE_READ_MS = 15_000;
let chanceReadAt = 0;
let chanceProblem: Problem = null;
let chanceWork: Promise<unknown> = Promise.resolve();

/** Runs Second Chance's steps one at a time, so a look and a read never write over each other. */
function chanceStep<T>(step: () => Promise<T>): Promise<T> {
  const run = chanceWork.then(step, step);
  chanceWork = run.catch(() => undefined);
  return run;
}

async function chanceList(): Promise<ChanceCoin[]> {
  const { chance } = (await chrome.storage.local.get("chance")) as { chance?: unknown };
  return Array.isArray(chance) ? (chance as ChanceCoin[]) : [];
}

async function saveChance(coins: ChanceCoin[]): Promise<void> {
  await chrome.storage.local.set({ chance: coins });
  // The alarm runs only while something is followed.
  if (coins.length > 0) chrome.alarms.create("chance", { periodInMinutes: 1 });
  else void chrome.alarms.clear("chance");
}

/** A ring page has `mint` open (or none): a new coin starts followed, and a due read goes out. */
function viewing(mint: unknown, site: Site | null): Promise<void> {
  return chanceStep(async () => {
    const { chance: prefs } = await tooltipPrefs();
    if (!prefs.enabled) return;
    let coins = liveCoins(await chanceList(), prefs, Date.now());
    let fresh = false;
    if (typeof mint === "string" && isMintAddress(mint) && site) {
      fresh = !coins.some((c) => c.mint === mint);
      coins = noteView(coins, mint, site, Date.now());
      await saveChance(coins);
    }
    if (fresh || Date.now() - chanceReadAt >= CHANCE_READ_MS) await readChance(coins);
  });
}

/** Reads the followed coins' market caps and tells of their moves. Inside a chanceStep only. */
async function readChance(listed?: ChanceCoin[]): Promise<void> {
  const prefs = (await tooltipPrefs()).chance;
  const { key, refused } = await stored();
  // Turned off: nothing is read, and the alarm stops until a coin is looked at with it on again.
  if (!prefs.enabled) return void chrome.alarms.clear("chance");
  const coins = liveCoins(listed ?? (await chanceList()), prefs, Date.now());
  if (!key || refused || coins.length === 0) {
    await saveChance(coins);
    return;
  }
  chanceReadAt = Date.now();
  let answer: Awaited<ReturnType<typeof api.stats>>;
  try {
    // Coins with no base yet (just opened) get their price looked up now, so the cap the move is
    // measured from is current, not the last snapshot's (user report 2026-12-17).
    answer = await api.stats(
      key,
      coins.map((c) => c.mint),
      coins.filter((c) => c.baseMcapUsd === null).map((c) => c.mint),
    );
    chanceProblem = null;
  } catch (e) {
    if (isRefusal(e)) noteFailure(e);
    chanceProblem = isRefusal(e) ? "refused" : "offline";
    return;
  }
  const { coins: next, hits } = readCoins(coins, answer.tokens, prefs, Date.now());
  await saveChance(next);
  if (hits.length === 0 || (!prefs.notify && !prefs.toast)) return;
  const states = await pageStates();
  for (const hit of hits) {
    // The coin's page is in front of the reader (user ask 2026-12-17): they see it move, so no
    // toast and no notification. Its level still counts as told, so it isn't told later.
    const { watching, tabId } = chanceTarget(states, hit.mint);
    if (watching) continue;
    const { title, message } = hitWords(hit, Date.now());
    const site = next.find((c) => c.mint === hit.mint)?.site ?? "axiom";
    if (prefs.notify)
      chrome.notifications.create(`chance:${hit.mint}:${hit.level}:${site}`, {
        type: "basic",
        iconUrl: "icons/icon-128.png",
        title: `Second Chance · ${title}`,
        message,
      });
    // One tab toasts it, not every open one (user report 2026-12-17).
    if (prefs.toast && tabId !== null)
      void chrome.tabs.sendMessage(tabId, { type: "chanceHit", hit }).catch(() => undefined);
  }
}

async function chance(): Promise<ChanceAnswer> {
  return chanceStep(async () => {
    const prefs = (await tooltipPrefs()).chance;
    if (prefs.enabled && Date.now() - chanceReadAt >= CHANCE_READ_MS) await readChance();
    return {
      coins: shownCoins(liveCoins(await chanceList(), prefs, Date.now())),
      readAt: chanceReadAt,
      problem: chanceProblem,
    };
  });
}

function chanceForget(mint: unknown): Promise<{ ok: boolean }> {
  return chanceStep(async () => {
    const coins = await chanceList();
    await saveChance(typeof mint === "string" ? coins.filter((c) => c.mint !== mint) : []);
    return { ok: true };
  });
}

/** The site a ring page is on, from its address. */
function siteOf(url: string | undefined): Site | null {
  try {
    const host = new URL(url ?? "").hostname;
    if (/(^|\.)axiom\.trade$/.test(host)) return "axiom";
    if (/(^|\.)padre\.gg$/.test(host)) return "terminal";
    if (/(^|\.)gmgn\.ai$/.test(host)) return "gmgn";
  } catch {
    // Not a page address.
  }
  return null;
}

/** A coin's latest bubble map. Only a valid mint is asked for, so nothing else reaches the URL. */
async function bubble(mint: unknown): Promise<BubbleAnswer> {
  const { key } = await stored();
  if (!key) return { map: null, problem: "disconnected" };
  if (typeof mint !== "string" || !isMintAddress(mint)) return { map: null, problem: "untracked" };
  const epoch = accountEpoch;
  try {
    const { map } = await api.bubble(key, mint);
    if (epoch !== accountEpoch) return { map: null, problem: "disconnected" };
    return { map, problem: null };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return { map: null, problem: "untracked" };
    if (epoch !== accountEpoch) return { map: null, problem: "disconnected" };
    noteFailure(e);
    return { map: null, problem };
  }
}

/**
 * Trade Buddy: the coins the account's wallet bought, with their PnL. The last answer is kept in
 * session storage (cleared when the browser closes), so a reopened panel draws it at once while
 * the fresh read runs; `cached` asks for that alone.
 */
async function buddy(cached = false): Promise<BuddyRead> {
  const epoch = accountEpoch;
  const { key } = await stored();
  if (!key) return { buddy: null, problem: "disconnected" };
  if (!lastBuddy) {
    const { buddy: kept } = (await chrome.storage.session.get("buddy").catch(() => ({}))) as {
      buddy?: BuddyAnswer;
    };
    lastBuddy = kept ?? null;
  }
  if (cached) return { buddy: lastBuddy, problem };
  try {
    // No list: the API follows every wallet linked on Settings (Card 11), and a list would follow
    // only the linked ones in it. The panel names the wallets it kept from before 0.9.2 that the
    // answer doesn't follow (panel.ts notLinked).
    const answer = await api.buddy(key);
    // Another account's wallet: not drawn, and not kept for the session either.
    if (epoch !== accountEpoch) return { buddy: null, problem: null };
    lastBuddy = answer;
    problem = null;
    void chrome.storage.session.set({ buddy: lastBuddy }).catch(() => undefined);
  } catch (e) {
    if (epoch !== accountEpoch) return { buddy: null, problem: null };
    noteFailure(e);
  }
  return { buddy: lastBuddy, problem };
}

async function status(): Promise<Status> {
  const { key, wallet, aiReviews, pro, refused } = await stored();
  return {
    connected: Boolean(key),
    wallet: wallet ?? null,
    aiReviews: aiReviews === true,
    pro: pro === true,
    settings: await currentSettings(),
    problem: !key ? "disconnected" : refused && problem === null ? "refused" : problem,
  };
}

/**
 * Forgets what the worker holds in memory for the account (extension bug scan 2026-12-16): the
 * maps' totals of its alerted coins, the boards' stats and safety verdicts, and the coins its
 * boards follow live. They used to outlive a disconnect, and a new account's tooltip read the
 * last one's map totals for up to a minute.
 */
function forgetAccount(): void {
  accountEpoch += 1;
  feedInFlight = null;
  lastTokens = [];
  feedReadAt = 0;
  feedProblem = null;
  lastBuddy = null;
  totalsCache.clear();
  miniCache.clear();
  statsCache.clear();
  safetyCache.clear();
  boardMints.clear();
  void chrome.storage.session.remove(["buddy", "pendingCoin"]).catch(() => undefined);
}

/** Checks a key TrenchScanner's Settings handed over with the API, and keeps it. */
async function connect(raw: unknown): Promise<{ ok: boolean; error?: string }> {
  const key = typeof raw === "string" ? raw.trim() : "";
  if (!KEY_SHAPE.test(key))
    return { ok: false, error: "That doesn't look like an extension key. It starts with tsx_." };
  try {
    const me = await api.me(key);
    await chrome.storage.local.set({
      key,
      wallet: me.wallet,
      settings: me.settings,
      aiReviews: me.aiReviews === true,
      pro: me.pro === true,
    });
    // Another account's alerts were notified and read, and its runs marked, not this one's. The
    // run marks stayed until 2026-12-16 (bug scan): a key handed over in place of another's kept
    // the old account's marks, and the new one's coins were judged against them.
    await chrome.storage.local.remove(["refused", "alertsNotified", "alertsRead", "runsNotified"]);
    // Before anything else is awaited, so a read still out for the last key is dropped on arrival.
    forgetAccount();
    await syncLook(key, me.look);
    settingsReadAt = Date.now();
    problem = null;
    // An open panel redraws connected.
    void chrome.runtime.sendMessage({ type: "connected" }).catch(() => undefined);
    return { ok: true };
  } catch (e) {
    if (e instanceof ApiError && e.status === 403)
      return { ok: false, error: "This account needs a paid subscription to use the extension." };
    if (e instanceof ApiError && e.status === 401)
      return { ok: false, error: "That key isn't valid. It may have been revoked in Settings." };
    return { ok: false, error: "Couldn't reach TrenchScanner. Check your connection and try again." };
  }
}

async function handle(request: PanelRequest): Promise<unknown> {
  switch (request.type) {
    case "status":
      return status();
    case "feed":
      return feed();
    case "site":
      return site(request);
    case "siteCancel":
      return cancelSite(request.id);
    case "buddy":
      return buddy(request.cached === true);
    case "coin":
      return coin(request.mint);
    case "minimaps":
      return minimaps(request.mints);
    case "buddyWallet":
      return buddyWallet(request.wallet, request.link === true);
    case "chance":
      return chance();
    case "chanceForget":
      return chanceForget(request.mint);
    case "openAs":
      return setOpenAs(request.mode);
    case "popout":
      await openPopout(request.tab);
      return true;
    case "windowSetup":
      return { settings: await currentSettings(), tooltip: await tooltipPrefs() } satisfies WindowSetup;
    case "alertsSeen":
      await noteAlerts(
        lastTokens,
        Array.isArray(request.mints) ? request.mints.filter((m) => typeof m === "string") : [],
      );
      return { ok: true };
    case "disconnect": {
      // Everything this account left here goes (audit 2026-11-28, EX-22). The settings, display
      // choices, snoozed coins and run marks used to stay, against the privacy page's "removes
      // them", and the next account to connect inherited them: its own were older than the ones
      // left behind, so syncLook saved the last user's choices to it. The account keeps its own
      // copy of the settings and choices, and gets them back when it connects again.
      await chrome.storage.local.remove([
        "key",
        "wallet",
        "aiReviews",
        "pro",
        "refused",
        "alertsNotified",
        "alertsRead",
        "settings",
        "tooltip",
        "tooltipSavedAt",
        "runsNotified",
        "coinWindow",
        "tradeWindowBounds",
        "chance",
      ]);
      void chrome.alarms.clear("chance");
      const defaults = cleanTooltip(undefined);
      setAlertsAlarm(defaults);
      tellRingTabs({ type: "tooltipChanged", prefs: defaults });
      void chrome.action.setBadgeText({ text: "" });
      forgetAccount();
      problem = "disconnected";
      return { ok: true };
    }
    case "saveSettings": {
      const { key } = await stored();
      await chrome.storage.local.set({ settings: request.settings });
      tellRingTabs({ type: "settingsChanged", settings: request.settings });
      if (key) await api.saveSettings(key, request.settings).catch((e: unknown) => noteFailure(e));
      return { ok: true };
    }
    case "tooltip":
      return tooltipPrefs();
    case "saveTooltip":
      await saveTooltip(request.prefs);
      return { ok: true };
    case "snooze":
      await snooze(request.mint, request.minutes);
      return { ok: true };
    case "pendingCoin": {
      const { pendingCoin } = (await chrome.storage.session.get("pendingCoin").catch(() => ({}))) as {
        pendingCoin?: { mint: string; at: number };
      };
      await chrome.storage.session.remove("pendingCoin").catch(() => undefined);
      // A Look up asked for long ago was never opened: it isn't shown out of the blue later.
      return pendingCoin && Date.now() - pendingCoin.at < 60_000 ? pendingCoin.mint : null;
    }
    default:
      return null;
  }
}

/**
 * The rings (README "Rings"): the content script on Axiom, Terminal and GMGN asks
 * which addresses on screen are the reader's alerts. It is answered from the panel's own feed
 * (re-read when older than RING_FEED_MS), so no ring sends an address from a page. The safety
 * option (`safety`) and the coin-page tools (`holders`, the map tab) do, only while they are on.
 */
async function handleContent(
  request: ContentRequest,
  tabId: number | undefined,
  windowId?: number,
  site: Site | null = null,
): Promise<unknown> {
  if (tabId !== undefined) ringTabs.add(tabId);
  switch (request.type) {
    case "settings":
      return currentSettings();
    case "lookup": {
      const answer = await ringFeed();
      const byMint = new Map(answer.tokens.map((t) => [t.mint, t]));
      const tokens: LookupAnswer["tokens"] = {};
      for (const mint of Array.isArray(request.mints) ? request.mints.slice(0, 100) : []) {
        const t = byMint.get(mint);
        if (t) tokens[mint] = t;
      }
      return { tokens, problem: answer.problem } satisfies LookupAnswer;
    }
    case "tooltip":
      return tooltipPrefs();
    case "alerts": {
      if (!(await tooltipPrefs()).toast.enabled) return null;
      return ringFeed();
    }
    case "safety":
      return safety(request.mints);
    case "stats":
      return boardStats(request.mints, tabId);
    case "snooze":
      await snooze(request.mint, request.minutes);
      return { ok: true };
    case "toastClaim":
      return claimToastFor(request.key);
    case "viewing":
      await viewing(request.mint, site);
      return { ok: true };
    case "pro": {
      const { key, pro, refused } = await stored();
      return !!key && !refused && pro === true;
    }
    case "tradeWindow": {
      if (typeof request.mint !== "string" || !isMintAddress(request.mint)) return null;
      const { key, pro, wallet, refused } = await stored();
      if (!key || refused || pro !== true) return { ok: false };
      const fill = {
        ...(typeof request.buy === "number" && Number.isFinite(request.buy) ? { buy: request.buy } : {}),
        ...(typeof request.sell === "number" && Number.isFinite(request.sell) ? { sell: request.sell } : {}),
      };
      await openTradeWindow(request.mint, typeof wallet === "string" ? wallet : null, windowId, fill);
      return { ok: true };
    }
    case "openCoin": {
      if (typeof request.mint !== "string" || !isMintAddress(request.mint)) return null;
      await chrome.storage.session.set({ pendingCoin: { mint: request.mint, at: Date.now() } });
      // An open panel turns to it now; a closed one takes it as it opens.
      void chrome.runtime.sendMessage({ type: "openCoin", mint: request.mint }).catch(() => undefined);
      return { ok: true };
    }
    case "holders": {
      // Only the open coin's page, and only while the markers are on.
      if (!(await tooltipPrefs()).holderMarks.enabled) return null;
      const { map } = await bubble(request.mint);
      return map;
    }
    case "totals": {
      // Only a coin already in the reader's alerts, so a page can't send other addresses out.
      if (!lastTokens.some((t) => t.mint === request.mint)) return null;
      const cached = totalsCache.get(request.mint);
      if (cached && Date.now() - cached.at < TOTALS_MS) return cached.totals;
      const { map, problem: failed } = await bubble(request.mint);
      if (failed && failed !== "untracked") return null;
      const totals = map?.totals ?? null;
      if (totalsCache.size > 200) totalsCache.clear();
      totalsCache.set(request.mint, { at: Date.now(), totals });
      return totals;
    }
    default:
      return null;
  }
}

/** The trade window's pop-up, reused for the next coin while it is open. */
const TRADE_W = 420;
const TRADE_H = 760;

/**
 * Pro trade window (user ask 2026-12-08): TrenchScanner's own page for the coin's trade
 * (tradeWindowUrl), in a pop-up window beside the reader's browser window, where the wallet signs
 * as for every Pro trade. The extension holds no wallet and signs nothing; a pop-up already open is
 * pointed at the new coin and brought forward. No permission is needed: windows.create, windows.get
 * and tabs.update on the extension's own pop-up work without `tabs`.
 */
async function openTradeWindow(
  mint: string,
  account: string | null,
  besideWindow?: number,
  fill: { buy?: number; sell?: number } = {},
): Promise<void> {
  const url = tradeWindowUrl(mint, account, fill);
  const { tradeWindow } = (await chrome.storage.session.get("tradeWindow").catch(() => ({}))) as {
    tradeWindow?: { windowId: number; tabId: number };
  };
  if (tradeWindow) {
    try {
      await chrome.tabs.update(tradeWindow.tabId, { url, active: true });
      await chrome.windows.update(tradeWindow.windowId, { focused: true, drawAttention: true });
      return;
    } catch {
      // Closed since: a new one opens.
    }
  }
  // Where the reader last put it and how big (user ask 2026-12-08), else beside the browser window.
  const { tradeWindowBounds: saved } = (await chrome.storage.local
    .get("tradeWindowBounds")
    .catch(() => ({}))) as {
    tradeWindowBounds?: TradeBounds;
  };
  let left: number | undefined;
  let top: number | undefined;
  let width = TRADE_W;
  let height = TRADE_H;
  if (validBounds(saved)) ({ left, top, width, height } = saved);
  else if (besideWindow !== undefined) {
    const beside = await chrome.windows.get(besideWindow).catch(() => null);
    if (beside?.left !== undefined && beside.width !== undefined) {
      left = Math.max(0, beside.left + beside.width - TRADE_W - 24);
      top = (beside.top ?? 0) + 80;
    }
  }
  const made = await chrome.windows.create({
    url,
    type: "popup",
    width,
    height,
    focused: true,
    ...(left !== undefined ? { left, top } : {}),
  });
  const tabId = made?.tabs?.[0]?.id;
  if (made?.id !== undefined && tabId !== undefined)
    await chrome.storage.session.set({ tradeWindow: { windowId: made.id, tabId } }).catch(() => undefined);
}

interface TradeBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

function validBounds(b: unknown): b is TradeBounds {
  if (typeof b !== "object" || b === null) return false;
  const { left, top, width, height } = b as Partial<TradeBounds>;
  return (
    [left, top, width, height].every((n) => typeof n === "number" && Number.isFinite(n)) &&
    width! >= 320 &&
    height! >= 400
  );
}

// The trade pop-up's place and size, kept whenever the reader moves or resizes it, so it opens
// there next time (local only; removed on disconnect).
chrome.windows?.onBoundsChanged?.addListener((win) => {
  void (async () => {
    const { tradeWindow } = (await chrome.storage.session.get("tradeWindow").catch(() => ({}))) as {
      tradeWindow?: { windowId: number };
    };
    if (!tradeWindow || win.id !== tradeWindow.windowId) return;
    const bounds = { left: win.left, top: win.top, width: win.width, height: win.height };
    if (validBounds(bounds))
      await chrome.storage.local.set({ tradeWindowBounds: bounds }).catch(() => undefined);
  })();
});

/** A ring page: a tab of one of the three sites the manifest's content script runs on. */
const RING_HOSTS = /(^|\.)(axiom\.trade|padre\.gg|gmgn\.ai)$/;
function fromRingPage(sender: chrome.runtime.MessageSender): boolean {
  if (!sender.tab || typeof sender.url !== "string") return false;
  try {
    const url = new URL(sender.url);
    return url.protocol === "https:" && RING_HOSTS.test(url.hostname);
  } catch {
    return false;
  }
}

/** One of the extension's pages framed inside a site's page: the map tab's frame. */
function inPageFrame(sender: chrome.runtime.MessageSender): boolean {
  return (sender.frameId ?? 0) !== 0 && !(sender.tab?.url ?? "").startsWith(chrome.runtime.getURL(""));
}

/** The extension's own pages: the side panel, or the panel opened in a tab. */
function fromPanel(sender: chrome.runtime.MessageSender): boolean {
  return typeof sender.url === "string" && sender.url.startsWith(chrome.runtime.getURL(""));
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (typeof message !== "object" || message === null) return false;
  if (fromRingPage(sender)) {
    // Only the coin window's frame has a Trade button (map/page.ts): a ring page has no reason to
    // open the trade window or ask about Pro Mode, so it can't (extension audit 2026-12-17).
    const type = (message as { type?: unknown }).type;
    if (type === "tradeWindow" || type === "pro") return false;
    // Opened here, before anything is awaited, while the click that asked still counts as one.
    if ((message as { type?: unknown }).type === "openCoin" && sender.tab?.id !== undefined) {
      if (openAs === "popout") void openPopout();
      else void chrome.sidePanel.open({ tabId: sender.tab.id }).catch(() => undefined);
    }
    handleContent(message as ContentRequest, sender.tab?.id, sender.tab?.windowId, siteOf(sender.url)).then(
      sendResponse,
      () => sendResponse(null),
    );
    return true;
  }
  if (!fromPanel(sender)) return false;
  // The coin window's frame on a coin's page (content/mapTab.ts): its map's reads, the coin's card
  // and the display choices it draws them with, and only while the reader keeps the window on.
  if (inPageFrame(sender)) {
    const request = message as PanelRequest;
    if (request.type === "siteCancel") {
      sendResponse(cancelSite(request.id));
      return false;
    }
    if (request.type === "site") {
      tooltipPrefs()
        .then((prefs) => (prefs.mapTab.enabled ? site(request) : NO_SITE(403, "map_tab_off")))
        .then(sendResponse, () => sendResponse(null));
      return true;
    }
    // The ⚡ Trade button: whether the account has Pro Mode, and the trade window it opens.
    const content = message as ContentRequest;
    if (content.type === "pro" || content.type === "tradeWindow") {
      tooltipPrefs()
        .then((prefs) =>
          prefs.mapTab.enabled ? handleContent(content, sender.tab?.id, sender.tab?.windowId) : null,
        )
        .then(sendResponse, () => sendResponse(null));
      return true;
    }
    if (request.type !== "coin" && request.type !== "windowSetup") return false;
    tooltipPrefs()
      .then((prefs) => (prefs.mapTab.enabled ? handle(request) : null))
      .then(sendResponse, () => sendResponse(null));
    return true;
  }
  handle(message as PanelRequest).then(sendResponse, () => sendResponse(null));
  return true;
});

/**
 * TrenchScanner's site: "ping" says the extension is here (and whether it has a key the API still
 * takes), so Settings can offer one-click connect, also to replace a refused key. A refused key
 * also names its account (the shortened wallet the panel shows), so the site, signed in again as
 * that account, reconnects without a click (user ask 2026-10-24). Disconnecting in the panel
 * forgets the account, so a browser disconnected on purpose stays disconnected; "connect" hands over a key Settings just made for it.
 */
chrome.runtime.onMessageExternal.addListener((message: unknown, sender, sendResponse) => {
  if (typeof sender.origin !== "string" || !WEB_ORIGINS.has(sender.origin)) return false;
  if (typeof message !== "object" || message === null) return false;
  const m = message as { type?: unknown; key?: unknown };
  const work =
    m.type === "ping"
      ? stored().then(({ key, refused, wallet }) => ({
          ok: true,
          connected: Boolean(key) && !refused,
          refusedAccount: key && refused ? (wallet ?? null) : null,
          version: chrome.runtime.getManifest().version,
        }))
      : m.type === "connect"
        ? connect(m.key)
        : null;
  if (!work) return false;
  work.then(sendResponse, () => sendResponse(null));
  return true;
});
