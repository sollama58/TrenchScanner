import { SectionBoundary } from "./components/SectionBoundary";
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import {
  ACCESS_ENDED_EVENT,
  api,
  ApiError,
  post,
  SESSION_ENDED_EVENT,
  type Card,
  type Subscription,
  type User,
} from "./api";
import { cachedGet, invalidate, peek, prefetch } from "./cache";
import { hasReturnTo, takeReturnTo } from "./returnTo";
import {
  GUEST_DELAY_MINUTES,
  isGuest,
  reloadSessionToken,
  setAdmin,
  setGuest,
  setSessionToken,
} from "./session";
import { announceAuthChange, onAuthChange } from "./authSync";
import { usePolling } from "./hooks";
import { LiveTab } from "./tabs/LiveTab";
import { GuestLiveTab } from "./tabs/GuestLiveTab";
import {
  BookIcon,
  BubblesIcon,
  FlameIcon,
  GearIcon,
  LighthouseIcon,
  RocketIcon,
  ToolsIcon,
  LogoMark,
  LockIcon,
  MenuIcon,
  PhoneIcon,
  PulseIcon,
  RobotIcon,
  ShieldIcon,
  SlidersIcon,
  WalletIcon,
} from "./components/Icons";
import {
  TAB_DATA,
  loadAdminTab,
  loadFdsaTab,
  loadSimulatorTab,
  loadHackathonTab,
  loadTradingModelsTab,
  loadConnectTab,
  loadAgentKitTab,
  resolveTab,
  loadFiltersTab,
  loadLighthouseTab,
  loadNewPairsTab,
  loadModelTab,
  loadSettingsTab,
  loadSignIn,
  loaded,
  tabFromHash,
  isLoginHash,
  LOGIN_HASH,
  type Tab,
} from "./routes";
import { AlertNotifier, dropPush, resetSettings } from "./alerts";
import { resetHiddenTokens } from "./hiddenTokens";
import { resetScopeSettings } from "./scopeSettings";
import { resetWatchlist } from "./watchlist";
import { closeCustomize, useCustomize } from "./customize";
import { CustomizeModal, useOpenedOnce } from "./livePanels";
import { layoutPrefsSync } from "./layoutPrefs";
import { AnnouncementBar } from "./components/AnnouncementBar";
import { currentSignIn, hasPendingLink, mayReplaceSignIn, redeemLinkCode, takeLinkCode } from "./deviceLink";
import { closeSage, useSageMint } from "./sage";
import { closeWallet, useWalletAddress } from "./walletModal";
import { PageLoader } from "./components/PageLoader";
import { beginWait, markNavigation } from "./loadTracker";
import { unbindAppearance } from "./appearance";
import { TokenModalHost } from "./components/TokenModalHost";
import { closeTokenModal, openTokenModal } from "./tokenModal";
import {
  clearTradeLink,
  onOpenToken,
  setTradeFill,
  tokenLinkFromUrl,
  tradeLinkFromUrl,
  tradeWindowFromUrl,
} from "./tradeLink";
import { useExtensionReconnect } from "./extensionReconnect";
import { onTradingSessionRefresh, setProState, proStateOf, tradeSettingsSync } from "./proTrade";
import { setTrackedAccount } from "./trackedWallets";
import { ProGraceBanner } from "./components/ProGraceBanner";
import { BugButton } from "./components/BugButton";
import { ThisIsFine } from "./components/ThisIsFine";
import { JoggingBot, SmokingBot } from "./components/BotMoods";
import { TwoFactorPromptHost } from "./components/TwoFactorPrompt";
import { onRecheckMe, setMe } from "./me";
import { Sidebar } from "./components/Sidebar";
import { useSidebarCollapsed } from "./sidebarPref";
import { HeaderBalances } from "./components/HeaderBalances";
import { clearPasses } from "./twoFactor";
import { loadedPrivyControls, privyConfig, usePrivyWanted, wantPrivy } from "./privyBridge";

// Only the Live tab ships in the first bundle. The others, and the wallet sign-in code (which a
// returning, signed-in visitor never needs), load on demand; main.tsx warms them once idle.
const LazyModelTab = lazy(() => loadModelTab().then((m) => ({ default: m.ModelTab })));
const LazyLighthouseTab = lazy(() => loadLighthouseTab().then((m) => ({ default: m.LighthouseTab })));
const LazyNewPairsTab = lazy(() => loadNewPairsTab().then((m) => ({ default: m.NewPairsTab })));
const LazyFiltersTab = lazy(() => loadFiltersTab().then((m) => ({ default: m.FiltersTab })));
const LazySettingsTab = lazy(() => loadSettingsTab().then((m) => ({ default: m.SettingsTab })));
const LazyAdminTab = lazy(() => loadAdminTab().then((m) => ({ default: m.AdminTab })));
const LazyFdsaTab = lazy(() => loadFdsaTab().then((m) => ({ default: m.FdsaTab })));
const LazySimulatorTab = lazy(() => loadSimulatorTab().then((m) => ({ default: m.SimulatorTab })));
const LazyHackathonTab = lazy(() => loadHackathonTab().then((m) => ({ default: m.HackathonTab })));
const LazyTradingModelsTab = lazy(() =>
  loadTradingModelsTab().then((m) => ({ default: m.TradingModelsTab })),
);
const LazyConnectTab = lazy(() => loadConnectTab().then((m) => ({ default: m.ConnectTab })));
const LazyAgentKitTab = lazy(() => loadAgentKitTab().then((m) => ({ default: m.AgentKitTab })));
const LazySignIn = lazy(() => loadSignIn().then((m) => ({ default: m.Landing })));
// The TokenSage view (and its charts) loads the first time a card or a Telegram link opens one.
const SageHost = lazy(() => import("./components/SageView").then((m) => ({ default: m.SageHost })));
// Utilities: its own chunk, loaded the first time the tab opens.
const UtilitiesTab = lazy(() => import("./tabs/UtilitiesTab").then((m) => ({ default: m.UtilitiesTab })));
// Portfolio: its own chunk too.
const PortfolioTab = lazy(() => import("./tabs/PortfolioTab").then((m) => ({ default: m.PortfolioTab })));
// The wallet detail modal loads the first time a wallet or a ?wallet= link opens it.
const WalletModalHost = lazy(() =>
  import("./components/WalletModal").then((m) => ({ default: m.WalletModalHost })),
);
// The pull-out utility panel on every tab (desktop only): loads once signed in with access.
const TradeWindow = lazy(() => import("./components/TradeWindow").then((m) => ({ default: m.TradeWindow })));
const QuickTradeDrawer = lazy(() =>
  import("./components/QuickTradeDrawer").then((m) => ({ default: m.QuickTradeDrawer })),
);
const UtilityDrawer = lazy(() =>
  import("./components/UtilityDrawer").then((m) => ({ default: m.UtilityDrawer })),
);
// The subscribe step (the burn button and its transaction builder) only matters to someone without access.
const SubscribeScreen = lazy(() =>
  import("./components/SubscribeScreen").then((m) => ({ default: m.SubscribeScreen })),
);
// Privy (email sign-in): only for someone choosing it, or already signed in with it.
const PrivyRoot = lazy(() => import("./privy"));

const TABS: { id: Tab; label: string; Icon: typeof PulseIcon }[] = [
  { id: "live", label: "Live", Icon: PulseIcon },
  // Models right under Live, with a bot icon (user ask 2026-12-09).
  { id: "model", label: "Models", Icon: RobotIcon },
  // Filters is where the feed is tuned and where alerts are set up.
  { id: "filters", label: "Filters", Icon: SlidersIcon },
  // The Lighthouse back in the tab bar, under Filters (user ask 2026-12-10, with the Beacon redesign).
  { id: "lighthouse", label: "Lighthouse", Icon: LighthouseIcon },
  // New Pairs, out of the Utilities modal into a tab of its own (user ask 2026-12-11): coins building
  // a base before a run. Signed-in users, free; a guest gets the locked screen.
  { id: "newpairs", label: "New Pairs", Icon: RocketIcon },
  // Lookups paid for with Burn Credits, on top of a subscription.
  { id: "utilities", label: "Utilities", Icon: ToolsIcon },
  { id: "settings", label: "Settings", Icon: GearIcon },
];
/** Pro Mode only (see portfolioOn below), opened from the wallet menu rather than the tab bar (user ask 2026-10-18). */
const PORTFOLIO_TAB = { id: "portfolio" as Tab, label: "Portfolio", Icon: WalletIcon };
/** Only shown to admin wallets; the /admin routes behind it check the wallet again server-side. */
const ADMIN_TAB = { id: "admin" as Tab, label: "Admin", Icon: ShieldIcon };
/** FDSA, the AI desk's page (user ask 2026-11-01): unlinked, so never in the tab bar; #fdsa opens it. */
const FDSA_TAB = { id: "fdsa" as Tab, label: "FDSA" };
/** The coin simulator (user ask 2026-12-05): its own page, linked from Utilities rather than the tab bar. */
const SIMULATOR_TAB = { id: "simulator" as Tab, label: "Coin simulator" };
/**
 * The Long Tail hackathon page (user ask 2026-12-06): Overhang's one home, at #hackathon, off the
 * tab bar. Open to everyone, so a judge's link shows it without a wallet or the guest button.
 */
const HACKATHON_TAB = { id: "hackathon" as Tab, label: "Overhang" };
/**
 * The Trading Models page (user ask 2026-12-09): the exit model behind every Profit figure,
 * view-only, off the tab bar. The Profit labels' links were taken off (user ask 2026-12-09); the
 * model detail's Profit note still links to #tradingmodels.
 */
const TRADING_MODELS_TAB = { id: "tradingmodels" as Tab, label: "Trading models" };
/**
 * Approving an AI app's connection to the MCP server (Agentic Trading, 2026-12-09), at
 * #connect?request=<id>, off the tab bar. Signed in only: a signed-out visitor signs in first.
 */
const CONNECT_TAB = { id: "connect" as Tab, label: "Connect an app" };
/** The Agent Kit (Agentic Trading phase 3, 2026-12-09), at #agentkit, off the tab bar; Settings links it. */
const AGENT_KIT_TAB = { id: "agentkit" as Tab, label: "Agent Kit" };
/** Asyl, the wallet-link explorer: linked from the sign-in page's footer (the sidebar leaves it out for now). */
const ASYL_URL = "https://asyl.trenchscanner.app";

/** The open tab's view, which the selected tab button controls. */
const TAB_PANEL_ID = "tab-panel";

type Session =
  | { state: "loading" }
  | { state: "signed-out" }
  /** Looking around without a wallet: the default model's feed, everything else locked. */
  | { state: "guest" }
  | { state: "unreachable"; message: string }
  /** Opened from a desktop's pairing QR: redeeming the code, or saying why it didn't work. */
  | { state: "linking"; error?: string }
  | { state: "signed-in"; user: User };

/** How often an open, signed-in page re-reads its session for Pro Mode changes. */
const PRO_RECHECK_MS = 2 * 60_000;
/** A burst of 401s (every open view polling at once) re-reads the session once. */
const SESSION_ENDED_RECHECK_MS = 5_000;

/**
 * Forgets everything this page holds for one account, when it signs out or another takes its
 * place: two-factor passes, cached answers, settings, the watchlist and the open token view (which
 * sits above the feed, so it would outlive the session it was read in).
 */
function resetAccountState(): void {
  clearPasses();
  invalidate();
  resetSettings();
  // The market bar and stars stay mounted across an account switch, so the store's own forget
  // (after every consumer unmounts) never runs; the next poll loads the new account's (audit
  // 2026-10-23, WB-6).
  resetWatchlist();
  closeTokenModal();
}

/**
 * What this device keeps for an account beyond the page, dropped when that account leaves it (a
 * sign-out, or another account signing in): its push subscription, which would otherwise go on
 * bringing its alerts here, and its hidden tokens, Scope settings, trade defaults and layout, which
 * the next account to sign in would otherwise take as its own. The feed's look stays as this
 * browser's, but stops saving to the account. Not on a guest signing in: a guest's are theirs to keep.
 */
function forgetAccountOnDevice(): void {
  void dropPush();
  resetHiddenTokens();
  resetScopeSettings();
  tradeSettingsSync.reset();
  layoutPrefsSync.reset();
  unbindAppearance();
}

/**
 * The one Customize window (customize.ts), over every tab: its code loads on its first opening and
 * it stays mounted after, as the Live tab's windows do.
 */
function CustomizeHost({ guest, onAlerts }: { guest: boolean; onAlerts?: () => void }) {
  const open = useCustomize().open;
  const mounted = useOpenedOnce(open);
  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <SectionBoundary label="Customize" onClose={closeCustomize}>
        <CustomizeModal guest={guest} onAlerts={onAlerts} />
      </SectionBoundary>
    </Suspense>
  );
}

export function App() {
  // A returning visitor starts signed in as last time (src/cache.ts keeps the answer), so their
  // feed paints at once; the check below signs them out if the session has since ended.
  const [session, setSession] = useState<Session>(() => {
    // A pairing link wins over whatever this browser remembered: scanning is asking to sign in.
    if (hasPendingLink()) return { state: "linking" };
    const user = peek<User>("/auth/me")?.data;
    if (user) return { state: "signed-in", user };
    return isGuest() ? { state: "guest" } : { state: "loading" };
  });
  const [wantedTab, setTab] = useState<Tab>(tabFromHash);
  // The sidebar's drawer on tablets and phones (a desktop always shows the sidebar).
  const [menuOpen, setMenuOpen] = useState(false);
  // The extension's Pro trade window (TradeWindow.tsx): this page is a pop-up for one coin's trade.
  const [tradeWindow] = useState(() => tradeWindowFromUrl());
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  // A desktop's sidebar folded to its icon rail, remembered in this browser across reloads.
  const [sidebarCollapsed, toggleSidebar] = useSidebarCollapsed();
  const sageMint = useSageMint();
  const walletAddress = useWalletAddress();
  // The session as last rendered, for the cross-tab and session-ended handlers below.
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const checkSession = (maxAgeMs: number) => {
    // index.html already started this request; cachedGet adopts it rather than sending another.
    cachedGet<User>("/auth/me", maxAgeMs)
      .then((user) => {
        const prev = sessionRef.current;
        // Another account now holds this browser's session (another tab signed in as it): nothing
        // read for the old one may stay on screen. Likewise a guest or signed-out page that
        // another tab signed in. A page still loading has nothing of anyone's to drop.
        if (
          (prev.state === "signed-in" && prev.user.id !== user.id) ||
          prev.state === "guest" ||
          prev.state === "signed-out"
        ) {
          setGuest(false);
          if (prev.state === "signed-in") forgetAccountOnDevice();
          resetAccountState();
        }
        // The same answer as before keeps the session object, so a routine re-read redraws nothing.
        setSession((p) =>
          p.state === "signed-in" && JSON.stringify(p.user) === JSON.stringify(user)
            ? p
            : { state: "signed-in", user },
        );
      })
      .catch((e: unknown) => {
        // Only a real "not signed in" answer ends the session and clears what this device kept.
        if (e instanceof ApiError && e.status === 401) {
          const wasSignedIn = sessionRef.current.state === "signed-in";
          setSessionToken(null);
          if (wasSignedIn) forgetAccountOnDevice();
          resetAccountState();
          setSession({ state: "signed-out" });
          // The other tabs share the session that just ended.
          if (wasSignedIn) announceAuthChange({ kind: "signed-out" });
          return;
        }
        // The API is down or restarting (a network error, a 502 or 503 during a deploy): a
        // remembered session keeps showing its saved data while polling retries. Without one,
        // say so rather than offering a sign-in that can't work right now.
        if (peek<User>("/auth/me")) return;
        setSession({
          state: "unreachable",
          message: e instanceof Error ? e.message : String(e),
        });
      });
  };

  useEffect(() => {
    // takeLinkCode hands the code out once, so StrictMode's second run finds nothing to redeem
    // (and, still "linking", checks no session either).
    const linkCode = takeLinkCode();
    if (linkCode !== undefined) redeem(linkCode);
    // A guest has no session to check: asking would only fetch a 401.
    else if (session.state !== "guest" && session.state !== "linking") checkSession(10_000);
    const onHash = () => setTab(tabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // Another tab of this browser signed in or out: the cookie (and any fallback token) it changed is
  // this page's too, so follow it rather than show one account while sending requests as another.
  useEffect(
    () =>
      onAuthChange((change) => {
        reloadSessionToken();
        const s = sessionRef.current;
        if (s.state === "linking") return;
        if (change.kind === "signed-out") {
          if (s.state !== "signed-in") return;
          forgetAccountOnDevice();
          resetAccountState();
          setSession({ state: "signed-out" });
          return;
        }
        if (s.state === "signed-in" && s.user.id === change.userId) return;
        checkSession(-1);
      }),
    [],
  );

  // A call answered "not signed in" (signed out on another device, say): re-read the session now.
  useEffect(() => {
    let lastAt = 0;
    const onEnded = () => {
      if (sessionRef.current.state !== "signed-in") return;
      if (Date.now() - lastAt < SESSION_ENDED_RECHECK_MS) return;
      lastAt = Date.now();
      checkSession(-1);
    };
    window.addEventListener(SESSION_ENDED_EVENT, onEnded);
    return () => window.removeEventListener(SESSION_ENDED_EVENT, onEnded);
  }, []);

  // Signed in, with a page that sent the visitor here to sign in (Asyl, ?return=): back to it, once
  // the API confirms the session. Not on the remembered session alone, which may have ended, or the
  // two pages would send the visitor back and forth.
  useEffect(() => {
    if (session.state !== "signed-in" || !hasReturnTo()) return;
    let live = true;
    cachedGet<User>("/auth/me", -1)
      .then(() => {
        const url = live ? takeReturnTo() : null;
        if (url) window.location.replace(url);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [session.state]);

  /** Phone side of pairing: the code from the desktop's QR becomes this phone's own session. */
  const redeem = (code: string | null) => {
    const failed =
      "This QR code has expired or was already used. On your desktop, open Settings, press " +
      '"Show QR code" and scan the new one.';
    if (code === null) {
      setSession({ state: "linking", error: failed });
      return;
    }
    // Someone already signed in here is asked before the link swaps them for the paired account;
    // saying no keeps their sign-in and drops the code unredeemed.
    currentSignIn()
      .then((current) => {
        if (!mayReplaceSignIn(current, (q) => window.confirm(q))) {
          leaveLinking();
          return null;
        }
        return redeemLinkCode(code);
      })
      .then((user) => {
        if (!user) return;
        setGuest(false);
        resetAccountState();
        setSession({ state: "signed-in", user });
        announceAuthChange({ kind: "signed-in", userId: user.id });
      })
      .catch((e: unknown) => {
        setSession({
          state: "linking",
          // Every refusal from the API reads the same (expired, used or wrong); anything else is
          // the network or a blocked cookie, whose own message says more.
          error:
            e instanceof ApiError && e.status === 400 ? failed : e instanceof Error ? e.message : String(e),
        });
      });
  };

  /** Out of a failed pairing: whatever this browser was before, or the sign-in page. */
  const leaveLinking = () => {
    if (isGuest()) {
      setSession({ state: "guest" });
      return;
    }
    setSession({ state: "loading" });
    checkSession(-1);
  };

  const goTo = (t: Tab) => {
    window.location.hash = t === "live" ? "" : t;
    setTab(t);
    window.scrollTo({ top: 0 });
  };

  /** Settings, scrolled to one of its panels once the (lazy) tab has drawn it. */
  const openSettingsAt = (sectionId: string) => {
    goTo("settings");
    const until = Date.now() + 5_000;
    const find = () => {
      const el = document.getElementById(sectionId);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      else if (Date.now() < until) requestAnimationFrame(find);
    };
    requestAnimationFrame(find);
  };

  const signOut = async () => {
    // Off push first, while the session can still take the subscription off the account.
    await dropPush();
    forgetAccountOnDevice();
    await post("/auth/logout").catch(() => undefined);
    // Privy's own session too, so the next email sign-in asks again (only if it's loaded).
    await loadedPrivyControls()
      ?.logout()
      .catch(() => undefined);
    setSessionToken(null);
    resetAccountState();
    announceAuthChange({ kind: "signed-out" });
    // The form is lazy-loaded; this fetches the same chunk the bug button does.
    void import("./components/BugReportDialog").then((m) => m.clearBugReportDraft()).catch(() => undefined);
    setSession({ state: "signed-out" });
  };

  const enterGuest = () => {
    setGuest(true);
    // A guest's Customize changes stay on this device.
    unbindAppearance();
    invalidate();
    resetSettings();
    closeTokenModal();
    setSession({ state: "guest" });
    // On a phone the guest button sits below the fold; the feed should open at its top.
    window.scrollTo({ top: 0 });
  };

  /** From guest mode to the wallet sign-in page (#login). */
  const connectWallet = () => {
    window.location.hash = LOGIN_HASH;
    setGuest(false);
    invalidate();
    closeTokenModal();
    setSession({ state: "signed-out" });
    window.scrollTo({ top: 0 });
  };

  const signedIn = session.state === "signed-in";
  const guest = session.state === "guest";
  const ModelTab = loaded.model?.ModelTab ?? LazyModelTab;
  const LighthouseTab = loaded.lighthouse?.LighthouseTab ?? LazyLighthouseTab;
  const NewPairsTab = loaded.newpairs?.NewPairsTab ?? LazyNewPairsTab;
  const FiltersTab = loaded.filters?.FiltersTab ?? LazyFiltersTab;
  const SettingsTab = loaded.settings?.SettingsTab ?? LazySettingsTab;
  const AdminTab = loaded.admin?.AdminTab ?? LazyAdminTab;
  const FdsaTab = loaded.fdsa?.FdsaTab ?? LazyFdsaTab;
  const SimulatorTab = loaded.simulator?.SimulatorTab ?? LazySimulatorTab;
  const HackathonTab = loaded.hackathon?.HackathonTab ?? LazyHackathonTab;
  const TradingModelsTab = loaded.tradingmodels?.TradingModelsTab ?? LazyTradingModelsTab;
  const ConnectTab = loaded.connect?.ConnectTab ?? LazyConnectTab;
  const AgentKitTab = loaded.agentkit?.AgentKitTab ?? LazyAgentKitTab;
  const Landing = loaded.signin?.Landing ?? LazySignIn;
  const isAdmin = signedIn && session.user.isAdmin;
  // Every render, like setProState: panels deep in a tab read the user from here (me.ts).
  useEffect(() => setMe(signedIn ? session.user : null));
  // A Privy account's wallet lives in Privy's code: load it so burns and trades can sign.
  const privyAccount = signedIn && session.user.signInMethod === "privy";
  useEffect(() => {
    if (privyAccount) wantPrivy();
  }, [privyAccount]);
  const privyWanted = usePrivyWanted();
  const [privyAppId, setPrivyAppId] = useState<string | null>(null);
  useEffect(() => {
    if (!privyWanted) return;
    void privyConfig().then((c) => setPrivyAppId(c.enabled && c.appId ? c.appId : null));
  }, [privyWanted]);
  useEffect(() => setAdmin(isAdmin));
  // Pro Mode, for the token modal's Trade panel (null hides all of it).
  const pro = signedIn ? proStateOf(session.user) : null;
  // A trade from the extension's Trade Buddy (tradeLink.ts): the coin's token view opens with its
  // Trade panel filled in, once signed in. Without Pro Mode it opens the coin alone.
  useEffect(() => {
    if (!signedIn) return;
    const fill = tradeLinkFromUrl();
    // Or a coin the extension links to (?token=), opened alone.
    const mint = fill?.mint ?? tokenLinkFromUrl();
    if (!mint) return;
    clearTradeLink();
    setTradeFill(fill);
    void api<Card>(`/tokens/${mint}/card`).then(
      (card) => openTokenModal(card, Date.now()),
      () => setTradeFill(null),
    );
  }, [signedIn]);
  // A click on an alert's notification while this tab is open (public/sw.js, or the page's own
  // fallback notification): the coin opens here, with no reload.
  useEffect(
    () =>
      onOpenToken((mint) => {
        void api<Card>(`/tokens/${mint}/card`).then(
          (card) => openTokenModal(card, Date.now()),
          () => undefined,
        );
      }),
    [],
  );
  // Every render: setProState ignores a state equal to the one it has.
  useEffect(() => setProState(pro));
  // A 404 from build, send, or status means Pro or the public trading flag changed. Re-read
  // /auth/me so the Trade panel hides. A signature already sent stays locked until it settles.
  const checkSessionRef = useRef(checkSession);
  checkSessionRef.current = checkSession;
  useEffect(() => onTradingSessionRefresh(() => checkSessionRef.current(0)), []);
  // Labeled wallets are the account's own: another account (or a change of Pro Mode) reads afresh.
  useEffect(() => setTrackedAccount(pro?.wallet ?? null, !!pro?.pro));
  // Pro Mode changes while a page stays open: a wallet that has just held its hour in the top 250
  // (or was granted it) gets the Trade panel, one in its grace sees the warnings go or the panel
  // close. So a signed-in session is re-read every few minutes, and when the tab comes back into
  // view after a while.
  useEffect(() => {
    if (!signedIn) return;
    let lastRead = Date.now();
    const reread = () => {
      lastRead = Date.now();
      checkSession(0);
    };
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") reread();
    }, PRO_RECHECK_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastRead > 60_000) reread();
    };
    document.addEventListener("visibilitychange", onVisible);
    const stopRecheck = onRecheckMe(reread);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      stopRecheck();
    };
  }, [signedIn]);
  // The Portfolio tab only for Pro Mode wallets (user decision 2026-10-18).
  const portfolioOn = !!pro?.pro;
  const tabs = isAdmin ? [...TABS, ADMIN_TAB] : TABS;
  // #admin without an admin wallet reads as the Live tab, so a tab is always the
  // highlighted one and a hidden tab is never drawn for anyone else (routes.ts resolveTab).
  const tab: Tab = resolveTab(wantedTab, { isAdmin, portfolioOn });
  // A new tab, or signing in or out, is a new page: its load gets the full loader.
  useEffect(markNavigation, [tab, session.state]);
  const tabLabel =
    [
      ...TABS,
      ADMIN_TAB,
      PORTFOLIO_TAB,
      FDSA_TAB,
      SIMULATOR_TAB,
      HACKATHON_TAB,
      TRADING_MODELS_TAB,
      CONNECT_TAB,
      AGENT_KIT_TAB,
    ].find((t) => t.id === tab)?.label ?? "";
  const loaderLabel =
    session.state === "signed-in" || session.state === "guest"
      ? `Loading ${tabLabel || "TrenchScanner"}`
      : "Loading TrenchScanner";
  // The tab bar's button for this view, when it shows one (Portfolio, which the wallet menu opens,
  // and the pages opened from links have none): it names the tab panel.
  const tabButtonShown = (guest ? TABS : tabs).some((t) => t.id === tab);
  const panelProps = {
    role: "tabpanel",
    id: TAB_PANEL_ID,
    ...(tabButtonShown ? { "aria-labelledby": `tab-${tab}` } : { "aria-label": tabLabel }),
  };
  // One <h1> per view, for screen readers and outlines; the design shows the brand and the tab bar
  // instead. The sign-in page and the Utilities tab have their own visible one.
  const heading =
    (session.state === "signed-out" && tab !== "hackathon") || (signedIn && tab === "utilities")
      ? null
      : guest || signedIn || session.state === "signed-out"
        ? `TrenchScanner: ${tabLabel}`
        : "TrenchScanner";

  // The sidebar for a session or a guest; the sign-in page and the loading screens keep the plain bar.
  const shell = (signedIn || guest) && !tradeWindow;
  // The signed-out home and #login pages draw their own full-bleed header (Landing.tsx).
  const landing = session.state === "signed-out" && tab !== "hackathon";
  const sidebarTabs = guest ? TABS : tabs;

  return (
    <div
      className={`app${landing ? " landing-app" : ""}${shell ? " has-sidebar" : ""}${shell && sidebarCollapsed ? " sidebar-collapsed" : ""}${tradeWindow ? " trade-window-app" : ""}`}
    >
      <div className="backdrop" aria-hidden />
      {shell && (
        <Sidebar
          tabs={sidebarTabs}
          tab={tab}
          goTo={goTo}
          guest={guest}
          user={signedIn ? session.user : null}
          open={menuOpen}
          onClose={closeMenu}
          onConnect={connectWallet}
          onSettings={openSettingsAt}
          onPortfolio={portfolioOn ? () => goTo("portfolio") : undefined}
          portfolioOpen={tab === "portfolio"}
          onSignOut={() => void signOut()}
          panelId={TAB_PANEL_ID}
          collapsed={sidebarCollapsed}
          onToggleCollapsed={toggleSidebar}
        />
      )}
      {/* With the sidebar, a desktop has no top bar: this one shows on tablets and phones only
          (styles), with the menu button that opens the sidebar as a drawer. */}
      <header className={`topbar${shell ? " shell-bar" : ""}`} hidden={landing || undefined}>
        <div className="topbar-inner">
          {shell && (
            <button
              type="button"
              className="icon-btn menu-btn"
              onClick={() => setMenuOpen(true)}
              aria-label="Open the menu"
              aria-expanded={menuOpen}
            >
              <MenuIcon size={20} />
            </button>
          )}
          <a className="brand" href="#" onClick={() => goTo("live")}>
            <LogoMark />
            <span className="brand-name">
              Trench<span>Scanner</span> {!shell && <small className="brand-by">by ASDFASDFA</small>}
            </span>
          </a>
          <div className="topbar-right">
            {guest && (
              <button className="button primary connect-btn" onClick={connectWallet}>
                Connect wallet
              </button>
            )}
            {signedIn && <HeaderBalances />}
          </div>
        </div>
      </header>

      <main className="content">
        {heading && <h1 className="sr-only">{heading}</h1>}
        <PageLoader label={loaderLabel} />
        {/* The Admin tab's broadcast: for everyone, signed in, guest or signed out. */}
        {session.state !== "linking" && <AnnouncementBar />}
        {signedIn && <ProGraceBanner />}
        {session.state === "loading" && <Boot />}
        {session.state === "linking" &&
          (session.error ? (
            <section className="panel paywall" role="alert">
              <span className="paywall-icon">
                <PhoneIcon size={26} />
              </span>
              <h2>Couldn&apos;t sign this phone in</h2>
              <p className="muted">{session.error}</p>
              <button className="button primary" onClick={leaveLinking}>
                Continue
              </button>
            </section>
          ) : (
            <section className="panel paywall" aria-busy>
              <span className="paywall-icon">
                <PhoneIcon size={26} />
              </span>
              <h2>Signing this phone in…</h2>
              <p className="muted">Pairing with your desktop session.</p>
            </section>
          ))}
        {session.state === "unreachable" && (
          <ThisIsFine
            inShell
            title="Can't reach TrenchScanner"
            actions={
              <button
                className="primary"
                onClick={() => {
                  // The boot requests failed with the rest; drop them so every view asks again.
                  invalidate();
                  setSession({ state: "loading" });
                  checkSession(-1);
                }}
              >
                Try again
              </button>
            }
          >
            <SmokingBot />
            The server didn&apos;t answer ({session.message}). It may be restarting; try again in a moment.
          </ThisIsFine>
        )}
        {/* The hackathon page needs no session: a signed-out visitor's link opens it, not the sign-in page. */}
        {session.state === "signed-out" && tab === "hackathon" && (
          <div className="tab-view hack-signed-out">
            <SectionBoundary label="This page" resetKey={tab}>
              <Suspense fallback={<Boot />}>
                <HackathonTab walletWindow={false} />
              </Suspense>
              <p className="muted small hack-more">
                Overhang is part of TrenchScanner, which scans new Solana coins and alerts on the ones its
                models rate. <a href="#">See the rest of it</a>.
              </p>
            </SectionBoundary>
          </div>
        )}
        {session.state === "signed-out" && tab !== "hackathon" && (
          <Suspense fallback={<Boot />}>
            <Landing
              onGuest={enterGuest}
              onSignedIn={(user) => {
                // Anything cached while signed out (401s aside, e.g. /health/worker) is stale now.
                setGuest(false);
                invalidate();
                resetSettings();
                setSession({ state: "signed-in", user });
                announceAuthChange({ kind: "signed-in", userId: user.id });
              }}
            />
          </Suspense>
        )}
        {guest && (
          <div className="tab-view" key={tab} {...panelProps}>
            <SectionBoundary label="This tab" resetKey={tab}>
              {tab === "live" ? (
                <GuestLiveTab onConnect={connectWallet} />
              ) : tab === "model" ? (
                <Suspense fallback={<Boot />}>
                  <ModelTab guest />
                </Suspense>
              ) : tab === "lighthouse" ? (
                <Suspense fallback={<Boot />}>
                  <LighthouseTab guest />
                </Suspense>
              ) : tab === "hackathon" ? (
                <Suspense fallback={<Boot />}>
                  <HackathonTab />
                </Suspense>
              ) : tab === "tradingmodels" ? (
                <Suspense fallback={<Boot />}>
                  <TradingModelsTab guest />
                </Suspense>
              ) : tab === "agentkit" ? (
                <Suspense fallback={<Boot />}>
                  <AgentKitTab guest />
                </Suspense>
              ) : (
                <GuestLocked
                  label={
                    [...TABS, FDSA_TAB, SIMULATOR_TAB, CONNECT_TAB].find((t) => t.id === tab)?.label ?? "this"
                  }
                  onConnect={connectWallet}
                />
              )}
            </SectionBoundary>
          </div>
        )}
        {guest && sageMint && (
          <Suspense fallback={null}>
            <SectionBoundary label="TokenSage's read" resetKey={sageMint} onClose={closeSage}>
              <SageHost key={sageMint} mint={sageMint} guest onConnect={connectWallet} />
            </SectionBoundary>
          </Suspense>
        )}
        {guest && walletAddress && (
          <Suspense fallback={null}>
            <SectionBoundary label="This wallet's window" resetKey={walletAddress} onClose={closeWallet}>
              <WalletModalHost key={walletAddress} wallet={walletAddress} guest onConnect={connectWallet} />
            </SectionBoundary>
          </Suspense>
        )}
        {signedIn && tradeWindow && (
          <AccessGate walletAddress={session.user.walletAddress} onSignedOut={signOut}>
            <SectionBoundary label="The trade window" resetKey={tradeWindow.mint}>
              <Suspense fallback={<Boot />}>
                <TradeWindow link={tradeWindow} wallet={session.user.walletAddress} />
              </Suspense>
            </SectionBoundary>
          </AccessGate>
        )}
        {signedIn && !tradeWindow && (
          <AccessGate walletAddress={session.user.walletAddress} onSignedOut={signOut}>
            <AlertNotifier />
            <div className="tab-view" key={tab} {...panelProps}>
              <SectionBoundary label="This tab" resetKey={tab}>
                <Suspense fallback={<Boot />}>
                  {tab === "live" && (
                    <LiveTab goTo={goTo} walletAddress={session.user.walletAddress} isAdmin={isAdmin} />
                  )}
                  {tab === "model" && <ModelTab />}
                  {tab === "lighthouse" && <LighthouseTab />}
                  {tab === "newpairs" && <NewPairsTab />}
                  {tab === "filters" && <FiltersTab />}
                  {tab === "utilities" && <UtilitiesTab walletAddress={session.user.walletAddress} />}
                  {tab === "portfolio" && <PortfolioTab />}
                  {tab === "settings" && <SettingsTab goTo={goTo} />}
                  {tab === "admin" && <AdminTab goTo={goTo} />}
                  {tab === "fdsa" && <FdsaTab />}
                  {tab === "simulator" && <SimulatorTab />}
                  {tab === "hackathon" && <HackathonTab />}
                  {tab === "tradingmodels" && <TradingModelsTab />}
                  {tab === "connect" && <ConnectTab />}
                  {tab === "agentkit" && <AgentKitTab />}
                </Suspense>
              </SectionBoundary>
            </div>
            {/* The bottom-right pullouts: Quick Trade (Pro Mode) above the Utility wrench. Your trades
                live on the Portfolio tab; the Trades pullout came off (user ask 2026-12-08). */}
            {pro?.pro && (
              <Suspense fallback={null}>
                <SectionBoundary label="Quick Trade" resetKey={pro.wallet}>
                  <QuickTradeDrawer key={pro.wallet} />
                </SectionBoundary>
              </Suspense>
            )}
            {/* The Utilities tab has the same tools, with its own toolbar beside them. */}
            {tab !== "utilities" && (
              <Suspense fallback={null}>
                <SectionBoundary label="The utilities drawer">
                  <UtilityDrawer
                    walletAddress={session.user.walletAddress}
                    onMore={() => goTo("utilities")}
                  />
                </SectionBoundary>
              </Suspense>
            )}
            {sageMint && (
              <Suspense fallback={null}>
                <SectionBoundary label="TokenSage's read" resetKey={sageMint} onClose={closeSage}>
                  <SageHost key={sageMint} mint={sageMint} guest={false} onConnect={connectWallet} />
                </SectionBoundary>
              </Suspense>
            )}
            {walletAddress && (
              <Suspense fallback={null}>
                <SectionBoundary label="This wallet's window" resetKey={walletAddress} onClose={closeWallet}>
                  <WalletModalHost
                    key={walletAddress}
                    wallet={walletAddress}
                    guest={false}
                    onConnect={connectWallet}
                  />
                </SectionBoundary>
              </Suspense>
            )}
          </AccessGate>
        )}
        {(signedIn || guest) && !tradeWindow && (
          <CustomizeHost guest={guest} onAlerts={signedIn ? () => goTo("filters") : undefined} />
        )}
      </main>

      {!shell && (
        <footer className="site-foot faint small">
          <span>
            Alerts are for research, not financial advice. Memecoins can go to zero in minutes.{" "}
            <a href="/legal.html">Legal disclaimer</a> · <a href="/privacy.html">Privacy</a>
          </span>
          {/* Links out, each opening in a new browser tab. */}
          <span className="foot-links">
            <a
              className="foot-link"
              href={ASYL_URL}
              target="_blank"
              rel="noopener noreferrer"
              title="Open Asyl, the wallet-link explorer, in a new tab"
            >
              <BubblesIcon size={13} />
              <span>Asyl</span>
            </a>
            <a
              className="foot-link"
              href="https://holdex.live"
              target="_blank"
              rel="noopener noreferrer"
              title="Open HolDEX in a new tab"
            >
              <BookIcon size={13} />
              <span>HolDEX</span>
            </a>
            <a
              className="foot-link"
              href="https://alonisthe.dev"
              target="_blank"
              rel="noopener noreferrer"
              title="Open alonisthe.dev in a new tab"
            >
              <FlameIcon size={13} />
              <span>alonisthe.dev</span>
            </a>
          </span>
        </footer>
      )}
      <TokenModalHost />
      <TwoFactorPromptHost />
      {privyAppId && (
        <Suspense fallback={null}>
          <PrivyRoot appId={privyAppId} />
        </Suspense>
      )}
      {/* On every screen, signed in or not: bug reports and suggestions, read in Admin > Reports. */}
      <BugButton
        tab={signedIn || guest ? tab : session.state}
        signedIn={signedIn}
        guest={guest}
        walletAddress={signedIn ? session.user.walletAddress : null}
      />
    </div>
  );
}

/** Feed routes answer 402 without a subscription; show that instead of three broken tabs. */
function AccessGate({
  children,
  walletAddress,
  onSignedOut,
}: {
  children: React.ReactNode;
  walletAddress: string;
  onSignedOut: () => void;
}) {
  const { data, error, reload } = usePolling<Subscription>("/subscription", 300_000);
  const hasAccess = data?.hasAccess === true;
  // Signed in from #login with access already: on to the app, rather than a page that reads #login.
  useEffect(() => {
    if (hasAccess && isLoginHash())
      history.replaceState(null, "", window.location.pathname + window.location.search);
  }, [hasAccess]);
  // A Trench Overlay this account's sign-out disconnected gets a new key without a click.
  useExtensionReconnect(walletAddress, data?.reason);
  // A gated route said access has ended (api.ts): look again now rather than at the next poll,
  // so the paywall replaces the failing tabs. At most every 10 s, as every open tab's poll says so.
  const lastRecheck = useRef(0);
  useEffect(() => {
    const recheck = () => {
      if (Date.now() - lastRecheck.current < 10_000) return;
      lastRecheck.current = Date.now();
      reload();
    };
    window.addEventListener(ACCESS_ENDED_EVENT, recheck);
    return () => window.removeEventListener(ACCESS_ENDED_EVENT, recheck);
  }, [reload]);
  const warmed = useRef(false);
  useEffect(() => {
    if (!hasAccess || warmed.current) return;
    warmed.current = true;
    // Once the open tab has had its turn, fetch the other tabs' data too, so opening one paints
    // straight away (and refreshes behind) instead of showing skeletons while its calls run.
    const warm = () => {
      for (const t of Object.keys(TAB_DATA) as Tab[]) for (const p of TAB_DATA[t]) prefetch(p);
    };
    if ("requestIdleCallback" in window) window.requestIdleCallback(warm, { timeout: 5000 });
    else setTimeout(warm, 3000);
  }, [hasAccess]);
  if (error && !data) {
    // Signed in a moment ago but the API no longer knows us: the session didn't stick.
    if (error instanceof ApiError && error.status === 401)
      return (
        <section className="panel paywall">
          <h2>Your session ended</h2>
          <p className="muted">
            This browser didn't keep the sign-in. Sign in again; if it keeps happening, allow cookies for this
            site or set tracking prevention to Balanced.
          </p>
          <button className="button primary" onClick={onSignedOut}>
            Sign in again
          </button>
        </section>
      );
    return <p className="error center">Couldn't check your access: {error.message}</p>;
  }
  if (!data) return <Boot />;
  if (!data.hasAccess) {
    // Step 2 of #login (SubscribeScreen.tsx), shown on any address until the wallet has access.
    return (
      <Suspense fallback={<Boot />}>
        <SubscribeScreen sub={data} walletAddress={walletAddress} onCredited={reload} />
      </Suspense>
    );
  }
  return <>{children}</>;
}

/** What a guest sees on a tab that needs a wallet, in place of the tab. */
function GuestLocked({ label, onConnect }: { label: string; onConnect: () => void }) {
  return (
    <section className="panel paywall">
      <span className="paywall-icon">
        <LockIcon size={24} />
      </span>
      <h2>Connect a wallet to use {label}</h2>
      <p className="muted">
        You&apos;re in guest mode: the Live tab shows the top models&apos; alerts {GUEST_DELAY_MINUTES}{" "}
        minutes late, and the Models tab shows how every model is doing. Your own filters, model choices,
        alerts and settings are saved to your wallet.
      </p>
      <button className="button primary" onClick={onConnect}>
        Connect wallet
      </button>
    </section>
  );
}

/** Stands in for a screen whose code or session check is still loading; the loader waits on it. */
function Boot() {
  useEffect(() => beginWait(), []);
  return (
    <div className="boot">
      <JoggingBot />
    </div>
  );
}
