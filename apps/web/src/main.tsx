import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { UpdateBanner } from "./components/UpdateBanner";
import { ErrorBoundary } from "./components/ErrorBoundary";
import {
  loadAdminTab,
  loadFiltersTab,
  loadLighthouseTab,
  loadModelTab,
  loadNewPairsTab,
  loadSettingsTab,
  loadSignIn,
  loadSimulatorTab,
  loadHackathonTab,
  loadTradingModelsTab,
  loadConnectTab,
  loadAgentKitTab,
  tabFromHash,
} from "./routes";
import { firstScreenLoaded } from "./cache";
import { startVersionWatch } from "./version";
import { installTouchTips } from "./touchTips";
import { captureInstallPrompt } from "./installApp";
import { warmLivePanels } from "./livePanels";
import { captureReturnTo } from "./returnTo";
import "./fonts.css";
import "./styles.css";
import "./ember.css";
import "./cardStyles.css";
import "./models.css";

// A page that sent the visitor here to sign in (Asyl's ?return=): kept before Privy's sign-in or
// anything else rewrites the address.
captureReturnTo();
// Before anything lazy loads: a chunk removed by a deploy since this page loaded reloads the tab.
startVersionWatch();
// Phones and tablets: a tap shows what a desktop shows on hover.
installTouchTips();
// Chrome offers its install dialog once, early: hold it for the "Install the app" buttons.
captureInstallPrompt();

// index.html has already started this screen's API calls (window.__boot); start its code too.
const tab = tabFromHash();
if (tab === "model") void loadModelTab();
else if (tab === "lighthouse") void loadLighthouseTab();
else if (tab === "newpairs") void loadNewPairsTab();
else if (tab === "filters") void loadFiltersTab();
else if (tab === "settings") void loadSettingsTab();
else if (tab === "admin") void loadAdminTab();
else if (tab === "simulator") void loadSimulatorTab();
else if (tab === "hackathon") void loadHackathonTab();
else if (tab === "tradingmodels") void loadTradingModelsTab();
else if (tab === "connect") void loadConnectTab();
else if (tab === "agentkit") void loadAgentKitTab();
// A signed-out visitor needs the sign-in code next. index.html starts the sign-in page's showcase
// when this browser has no saved session: fetch the code now then, else once the session check says so.
if (window.__boot?.["/guest/best"]) void loadSignIn();
else
  void window.__boot?.["/auth/me"]?.then(
    (res) => {
      if (!res.ok) void loadSignIn();
    },
    () => void loadSignIn(),
  );

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
    <UpdateBanner />
  </StrictMode>,
);

// Once the first screen is up, fetch the other tabs' code (and the Live tab's windows) in the
// background so switching, or opening one, is instant.
// Not before the first screen's own API answers are in: on a phone link the ~150 KB of tab code
// otherwise shares the line with the feed and holds it back by most of a second (2026-10-19).
const warm = () => {
  void loadModelTab();
  void loadLighthouseTab();
  void loadNewPairsTab();
  void loadFiltersTab();
  void loadSettingsTab();
  void loadSignIn();
  warmLivePanels();
};
const warmWhenIdle = () => {
  if ("requestIdleCallback" in window) window.requestIdleCallback(warm, { timeout: 4000 });
  else setTimeout(warm, 2000);
};
void firstScreenLoaded().then(warmWhenIdle);
