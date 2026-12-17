import { beforeEach, describe, expect, it, vi } from "vitest";
import { token } from "./shared/testToken";
import type { OverlayToken } from "./shared/types";

// The service worker's message gates and its alert checks (audit EX-11), against a fake `chrome`
// that records what the worker registers and does. The API is mocked: nothing leaves the test.

const EXT_ID = "jhdfdijmhnomcdijohdfibelodhfiigl";
const EXT_URL = `chrome-extension://${EXT_ID}/`;
const KEY = `tsx_${"a".repeat(43)}`;
const A = "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN";
const B = "So11111111111111111111111111111111111111112";

type Listener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  reply: (r: unknown) => void,
) => unknown;
let onMessage: Listener;
let onMessageExternal: Listener;
let onAlarm: (alarm: { name: string }) => void;
const local = new Map<string, unknown>();
const notices: { id: string; title: string; message: string }[] = [];
const alarms: string[] = [];

function area(map: Map<string, unknown>) {
  return {
    async get(keys: string | string[]) {
      const list = typeof keys === "string" ? [keys] : keys;
      return Object.fromEntries(list.filter((k) => map.has(k)).map((k) => [k, structuredClone(map.get(k))]));
    },
    async set(items: Record<string, unknown>) {
      for (const [k, v] of Object.entries(items)) map.set(k, structuredClone(v));
    },
    async remove(keys: string | string[]) {
      for (const k of typeof keys === "string" ? [keys] : keys) map.delete(k);
    },
  };
}

let onBounds: (w: chrome.windows.Window) => void = () => undefined;
(globalThis as { chrome?: unknown }).chrome = {
  runtime: {
    id: EXT_ID,
    getURL: (path: string) => `${EXT_URL}${path}`,
    getManifest: () => ({ version: "0.9.1" }),
    sendMessage: () => Promise.resolve(),
    onMessage: { addListener: (l: Listener) => (onMessage = l) },
    onMessageExternal: { addListener: (l: Listener) => (onMessageExternal = l) },
  },
  storage: { local: area(local), session: area(new Map()) },
  action: {
    setBadgeText: async () => undefined,
    setBadgeBackgroundColor: async () => undefined,
    onClicked: { addListener: () => undefined },
  },
  alarms: {
    create: (name: string) => void alarms.push(`create ${name}`),
    clear: async (name: string) => void alarms.push(`clear ${name}`),
    onAlarm: { addListener: (l: typeof onAlarm) => (onAlarm = l) },
  },
  notifications: {
    create: (id: string, o: { title: string; message: string }) =>
      void notices.push({ id, title: o.title, message: o.message }),
    clear: () => undefined,
    onClicked: { addListener: () => undefined },
  },
  sidePanel: { setPanelBehavior: async () => undefined, open: async () => undefined },
  tabs: { create: async () => undefined, sendMessage: async () => undefined, update: vi.fn() },
  windows: {
    create: vi.fn(async () => ({ id: 50, tabs: [{ id: 51 }] })),
    get: vi.fn(async () => ({ left: 100, top: 20, width: 1600 })),
    update: vi.fn(async () => undefined),
    onBoundsChanged: { addListener: (l: (w: chrome.windows.Window) => void) => (onBounds = l) },
  },
};
const chromeMock = (globalThis as { chrome?: unknown }).chrome as {
  tabs: { update: ReturnType<typeof vi.fn> };
  windows: { create: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
};

const api = vi.hoisted(() => ({
  me: vi.fn(),
  feed: vi.fn(),
  site: vi.fn(),
  saveLook: vi.fn(async () => ({ ok: true })),
  saveSettings: vi.fn(),
  bubble: vi.fn(),
  safety: vi.fn(),
  token: vi.fn(),
  stats: vi.fn(),
  buddy: vi.fn(),
  buddyLink: vi.fn(),
  buddyUnlink: vi.fn(),
}));
vi.mock("./shared/api", async (original) => ({
  ...(await original<typeof import("./shared/api")>()),
  api,
}));
await import("./sw");
const { ApiError } = await import("./shared/api");

const panel = { id: EXT_ID, url: `${EXT_URL}panel.html` } as chrome.runtime.MessageSender;
const ringPage = {
  id: EXT_ID,
  url: "https://axiom.trade/pulse",
  tab: { id: 7, url: "https://axiom.trade/pulse" },
} as chrome.runtime.MessageSender;
const mapFrame = {
  id: EXT_ID,
  url: `${EXT_URL}map.html`,
  frameId: 3,
  tab: { id: 7, url: "https://axiom.trade/meme/x" },
} as chrome.runtime.MessageSender;

/** What the listener answered: `undefined` when it declined the message (returned false). */
async function send(listener: Listener, message: unknown, sender: chrome.runtime.MessageSender) {
  let reply: (r: unknown) => void = () => undefined;
  const answered = new Promise<unknown>((resolve) => (reply = resolve));
  const kept = listener(message, sender, reply);
  if (kept !== true) return Promise.race([answered, Promise.resolve(undefined)]);
  return answered;
}

const call = (mcapUsd: number, peakMcapUsd: number | null = null, ageMs = 60_000) => ({
  model: "m1",
  name: "Model One",
  tier: "high",
  confidence: 70,
  calibratedPct: 22,
  at: new Date(Date.now() - ageMs).toISOString(),
  mcapUsd,
  peakMcapUsd,
});

beforeEach(() => {
  local.clear();
  notices.length = 0;
  for (const f of Object.values(api)) f.mockReset();
  api.saveLook.mockResolvedValue({ ok: true });
  api.me.mockResolvedValue({ wallet: "7xQ1…k2Ab", settings: {}, look: null });
});

describe("who the service worker answers", () => {
  it("ignores another extension's messages", async () => {
    local.set("key", KEY);
    expect(await send(onMessage, { type: "status" }, { ...panel, id: "other" })).toBeUndefined();
  });

  it("answers the panel", async () => {
    local.set("key", KEY);
    expect(await send(onMessage, { type: "status" }, panel)).toMatchObject({ connected: true });
  });

  it("answers a ring page only from its own list, never the panel's requests", async () => {
    local.set("key", KEY);
    expect(await send(onMessage, { type: "disconnect" }, ringPage)).toBeNull();
    expect(local.get("key")).toBe(KEY);
    expect(await send(onMessage, { type: "settings" }, ringPage)).toMatchObject({ rings: expect.anything() });
  });

  it("answers a page that isn't the extension's or a ring site with nothing", async () => {
    local.set("key", KEY);
    const page = { id: EXT_ID, url: "https://evil.example/", tab: { id: 9 } } as chrome.runtime.MessageSender;
    expect(await send(onMessage, { type: "disconnect" }, page)).toBeUndefined();
    expect(local.get("key")).toBe(KEY);
  });

  it("lets the map tab's frame make map reads only, while the map tab is on", async () => {
    local.set("key", KEY);
    api.site.mockResolvedValue({ status: 200, body: "{}" });
    expect(await send(onMessage, { type: "disconnect" }, mapFrame)).toBeUndefined();
    expect(local.get("key")).toBe(KEY);
    const read = { type: "site", method: "GET", path: `/tokens/${A}/card`, body: null };
    expect(await send(onMessage, read, mapFrame)).toEqual({ status: 200, body: "{}" });
  });

  it("gives the coin window's frame the coin's card and its display choices, only while it is on", async () => {
    local.set("key", KEY);
    api.token.mockResolvedValue({ token: null });
    api.bubble.mockResolvedValue({ map: null });
    expect(await send(onMessage, { type: "coin", mint: A }, mapFrame)).toMatchObject({ token: null });
    expect(await send(onMessage, { type: "windowSetup" }, mapFrame)).toMatchObject({
      settings: expect.anything(),
      tooltip: expect.anything(),
    });
    // Nothing else the panel may ask.
    expect(await send(onMessage, { type: "buddy" }, mapFrame)).toBeUndefined();
    local.set("tooltip", { mapTab: { enabled: false } });
    expect(await send(onMessage, { type: "coin", mint: A }, mapFrame)).toBeNull();
  });

  it("cancels a map read the map gave up, at the API too (audit EX-10)", async () => {
    local.set("key", KEY);
    let signal: AbortSignal | undefined;
    api.site.mockImplementation(
      (_key: string, _read: unknown, s: AbortSignal) =>
        new Promise((_, reject) => {
          signal = s;
          s.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        }),
    );
    const read = { type: "site", method: "GET", path: `/tokens/${A}/holders/wait`, body: null, id: "r1" };
    const answer = send(onMessage, read, panel);
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(await send(onMessage, { type: "siteCancel", id: "r1" }, panel)).toEqual({ ok: true });
    expect(signal!.aborted).toBe(true);
    expect(await answer).toMatchObject({ status: 499 });
    expect(await send(onMessage, { type: "siteCancel", id: "r1" }, panel)).toEqual({ ok: false });
  });
});

describe("the Pro trade window (user ask 2026-12-08)", () => {
  it("pops up TrenchScanner's trade window for a Pro account only, and reuses it", async () => {
    local.set("key", KEY);
    local.set("wallet", "7xQ1…k2Ab");
    // The coin window's frame has the Trade button; a ring page has none, so it can't ask
    // (extension audit 2026-12-17).
    const page = { ...mapFrame, tab: { ...mapFrame.tab, windowId: 4 } } as chrome.runtime.MessageSender;
    local.set("pro", true);
    expect(await send(onMessage, { type: "pro" }, ringPage)).toBeUndefined();
    expect(await send(onMessage, { type: "tradeWindow", mint: A }, ringPage)).toBeUndefined();
    local.delete("pro");
    expect(await send(onMessage, { type: "pro" }, page)).toBe(false);
    expect(await send(onMessage, { type: "tradeWindow", mint: A }, page)).toEqual({ ok: false });
    expect(chromeMock.windows.create).not.toHaveBeenCalled();

    local.set("pro", true);
    expect(await send(onMessage, { type: "pro" }, page)).toBe(true);
    expect(await send(onMessage, { type: "tradeWindow", mint: A }, page)).toEqual({ ok: true });
    const url = `https://trenchscanner.app/?tradeWindow=${A}&as=${encodeURIComponent("7xQ1…k2Ab")}`;
    expect(chromeMock.windows.create).toHaveBeenCalledWith(
      expect.objectContaining({ url, type: "popup", left: 1600 + 100 - 420 - 24, top: 100 }),
    );
    // Open already: pointed at the next coin and brought forward, not a second window.
    await send(onMessage, { type: "tradeWindow", mint: B }, page);
    expect(chromeMock.windows.create).toHaveBeenCalledTimes(1);
    expect(chromeMock.tabs.update).toHaveBeenCalledWith(51, expect.objectContaining({ active: true }));
    expect(chromeMock.windows.update).toHaveBeenCalledWith(50, expect.objectContaining({ focused: true }));
    // Not an address: nothing opens.
    expect(await send(onMessage, { type: "tradeWindow", mint: "nope" }, page)).toBeNull();

    // The reader moves and resizes it; closed and opened again, it opens there.
    onBounds({ id: 99, left: 1, top: 1, width: 500, height: 800 } as chrome.windows.Window);
    onBounds({ id: 50, left: 30, top: 40, width: 480, height: 820 } as chrome.windows.Window);
    await vi.waitFor(() =>
      expect(local.get("tradeWindowBounds")).toEqual({ left: 30, top: 40, width: 480, height: 820 }),
    );
    chromeMock.tabs.update.mockRejectedValueOnce(new Error("No tab with id: 51"));
    await send(onMessage, { type: "tradeWindow", mint: A }, page);
    expect(chromeMock.windows.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ left: 30, top: 40, width: 480, height: 820 }),
    );
  });
});

describe("Trade Buddy", () => {
  it("asks for no wallet list, so every wallet linked on Settings is followed (Card 11)", async () => {
    local.set("key", KEY);
    // A wallet added in the panel before 0.9.2 stays in the display choices, but isn't sent.
    local.set("tooltip", { buddyWallets: [B] });
    api.buddy.mockResolvedValue({
      coins: [],
      wallets: [A],
      solUsd: null,
      pro: false,
      readAt: "",
      chainAt: null,
    });
    expect(await send(onMessage, { type: "buddy" }, panel)).toMatchObject({ buddy: { wallets: [A] } });
    expect(api.buddy).toHaveBeenCalledWith(KEY);
  });
});

describe("TrenchScanner's site", () => {
  it("is the only origin that may ping or hand over a key", async () => {
    const other = { origin: "https://trenchscanner.app.evil.example" } as chrome.runtime.MessageSender;
    expect(await send(onMessageExternal, { type: "ping" }, other)).toBeUndefined();
    expect(await send(onMessageExternal, { type: "connect", key: KEY }, other)).toBeUndefined();
    expect(api.me).not.toHaveBeenCalled();
    const site = { origin: "https://trenchscanner.app" } as chrome.runtime.MessageSender;
    expect(await send(onMessageExternal, { type: "ping" }, site)).toMatchObject({
      ok: true,
      connected: false,
    });
  });

  it("names a refused key's account in the ping, and takes a key the API accepts", async () => {
    const site = { origin: "https://www.trenchscanner.app" } as chrome.runtime.MessageSender;
    local.set("key", KEY);
    local.set("wallet", "7xQ1…k2Ab");
    local.set("refused", true);
    expect(await send(onMessageExternal, { type: "ping" }, site)).toMatchObject({
      connected: false,
      refusedAccount: "7xQ1…k2Ab",
    });
    expect(await send(onMessageExternal, { type: "connect", key: "nope" }, site)).toMatchObject({
      ok: false,
    });
    api.me.mockResolvedValue({ wallet: "7xQ1…k2Ab", settings: {}, look: null });
    const fresh = `tsx_${"b".repeat(43)}`;
    expect(await send(onMessageExternal, { type: "connect", key: fresh }, site)).toEqual({ ok: true });
    expect(local.get("key")).toBe(fresh);
    expect(local.has("refused")).toBe(false);
  });
});

describe("alert and run notifications", () => {
  async function readFeed(tokens: OverlayToken[]) {
    api.feed.mockResolvedValue({ tokens });
    await send(onMessage, { type: "feed" }, panel);
    // noteAlerts runs after the answer: a status read queues behind nothing, so wait on storage.
    await vi.waitFor(() => expect(local.has("alertsNotified")).toBe(true));
  }

  it("marks what is there on the first read, then notifies a new alert once", async () => {
    local.set("key", KEY);
    local.set("tooltip", { panel: { notify: true, badge: true, hideUnsafe: false } });
    await readFeed([token({ mint: A, modelCalls: [call(5_000)] })]);
    expect(notices).toEqual([]);
    await readFeed([
      token({ mint: A, modelCalls: [call(5_000)] }),
      token({ mint: B, modelCalls: [call(5_000)] }),
    ]);
    await vi.waitFor(() => expect(notices.map((n) => n.id)).toEqual([`alert:${B}`]));
    await readFeed([
      token({ mint: A, modelCalls: [call(5_000)] }),
      token({ mint: B, modelCalls: [call(5_000)] }),
    ]);
    expect(notices).toHaveLength(1);
  });

  it("notifies a run level once, counting the peak, and a drop once", async () => {
    local.set("key", KEY);
    local.set("tooltip", {
      runs: { enabled: true, levels: { 2: true, 3: false, 5: true, 10: true }, dropPct: 50 },
    });
    await readFeed([token({ mint: A, liveMcapUsd: 5_100, modelCalls: [call(5_000)] })]);
    await vi.waitFor(() => expect(local.has("runsNotified")).toBe(true));
    expect(notices).toEqual([]);
    // Peaked past 2x between reads, back to 1.6x now.
    await readFeed([token({ mint: A, liveMcapUsd: 8_000, modelCalls: [call(5_000, 10_500)] })]);
    await vi.waitFor(() => expect(notices.map((n) => n.id)).toEqual([`alert:${A}:run2`]));
    expect(notices[0]!.title).toBe("RING peaked 2x after its alert");
    // The call was a minute old: inside the leaderboard's window, so no "not a win" line.
    expect(notices[0]!.message).toBe("Alerted at $5.0K, peaked past $10.0K.");
    await readFeed([token({ mint: A, liveMcapUsd: 9_000, modelCalls: [call(5_000, 10_500)] })]);
    await readFeed([token({ mint: A, liveMcapUsd: 2_000, modelCalls: [call(5_000, 10_500)] })]);
    await vi.waitFor(() => expect(notices.map((n) => n.id)).toEqual([`alert:${A}:run2`, `alert:${A}:drop`]));
    await readFeed([token({ mint: A, liveMcapUsd: 1_900, modelCalls: [call(5_000, 10_500)] })]);
    expect(notices).toHaveLength(2);
  });

  it("says a run past the leaderboard's 15-minute window isn't a win (audit EX-8)", async () => {
    local.set("key", KEY);
    local.set("tooltip", {
      runs: { enabled: true, levels: { 2: true, 3: false, 5: true, 10: true }, dropPct: 0 },
    });
    const old = 40 * 60_000;
    await readFeed([token({ mint: A, liveMcapUsd: 5_100, modelCalls: [call(5_000, null, old)] })]);
    await vi.waitFor(() => expect(local.has("runsNotified")).toBe(true));
    await readFeed([token({ mint: A, liveMcapUsd: 10_200, modelCalls: [call(5_000, 10_200, old)] })]);
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    expect(notices[0]!.message).toBe(
      "Alerted at $5.0K, now $10.2K. Over 15 minutes after the alert, so not a leaderboard win.",
    );
  });

  it("forgets the run marks when run alerts are off, and the alarm reads nothing then", async () => {
    local.set("key", KEY);
    local.set("runsNotified", { [A]: { level: 2, dropped: false } });
    await readFeed([token({ mint: A, modelCalls: [call(5_000)] })]);
    await vi.waitFor(() => expect(local.has("runsNotified")).toBe(false));
    api.feed.mockClear();
    local.set("tooltip", { panel: { notify: false, badge: false, hideUnsafe: false } });
    onAlarm({ name: "alerts" });
    await new Promise((r) => setTimeout(r, 10));
    expect(api.feed).not.toHaveBeenCalled();
  });
});

describe("disconnecting (audit 2026-11-28, EX-22)", () => {
  it("removes everything the account left here, as the privacy page says", async () => {
    local.set("key", KEY);
    local.set("wallet", "7xQ1…k2Ab");
    local.set("settings", { minConfidence: 80 });
    local.set("tooltip", { snoozed: { [A]: Date.now() + 3_600_000 } });
    local.set("tooltipSavedAt", Date.now());
    local.set("runsNotified", { [A]: { level: 2, dropped: false } });
    local.set("alertsNotified", [A]);
    local.set("alertsRead", [A]);
    expect(await send(onMessage, { type: "disconnect" }, panel)).toEqual({ ok: true });
    expect([...local.keys()]).toEqual([]);
  });

  it("leaves the next account nothing to inherit: its look is not overwritten", async () => {
    local.set("key", KEY);
    await send(
      onMessage,
      { type: "saveTooltip", prefs: { snoozed: { [A]: Date.now() + 3_600_000 } } },
      panel,
    );
    await vi.waitFor(() => expect(api.saveLook).toHaveBeenCalledTimes(1));
    await send(onMessage, { type: "disconnect" }, panel);
    api.saveLook.mockClear();
    // another account connects in this browser; it has never saved a look
    local.set("key", `tsx_${"b".repeat(43)}`);
    const prefs = (await send(onMessage, { type: "tooltip" }, panel)) as { snoozed: Record<string, number> };
    expect(prefs.snoozed).toEqual({});
    expect(local.has("tooltipSavedAt")).toBe(false);
  });
});

describe("the once-a-minute alarm (audit 2026-11-28, EX-25)", () => {
  it("is set at start, cleared when nothing reads on it, and set again when something does", async () => {
    // the options start with the icon's count on
    expect(alarms[0]).toBe("create alerts");
    local.set("key", KEY);
    const off = { panel: { notify: false, badge: false, hideUnsafe: false }, runs: { enabled: false } };
    await send(onMessage, { type: "saveTooltip", prefs: off }, panel);
    expect(alarms.at(-1)).toBe("clear alerts");
    await send(onMessage, { type: "saveTooltip", prefs: { ...off, runs: { enabled: true } } }, panel);
    expect(alarms.at(-1)).toBe("create alerts");
  });
});

describe("bug scan 2026-12-16", () => {
  it("a failed Trade Buddy read doesn't tell the ring pages the feed is offline", async () => {
    local.set("key", KEY);
    api.feed.mockResolvedValue({ tokens: [] });
    expect(await send(onMessage, { type: "feed" }, panel)).toMatchObject({ problem: null });
    api.buddy.mockRejectedValue(new TypeError("network"));
    expect(await send(onMessage, { type: "buddy" }, panel)).toMatchObject({ problem: "offline" });
    expect(await send(onMessage, { type: "lookup", mints: [A] }, ringPage)).toMatchObject({ problem: null });
  });

  it("a key handed over in place of another drops the old account's run marks", async () => {
    local.set("key", KEY);
    local.set("runsNotified", { [A]: { level: 2, dropped: false } });
    api.me.mockResolvedValue({ wallet: "9zZ9…k2Ab", settings: {}, look: null });
    const site = {
      id: undefined,
      origin: "https://trenchscanner.app",
    } as unknown as chrome.runtime.MessageSender;
    expect(await send(onMessageExternal, { type: "connect", key: `tsx_${"b".repeat(43)}` }, site)).toEqual({
      ok: true,
    });
    expect(local.has("runsNotified")).toBe(false);
  });
});

describe("Second Chance", () => {
  it("follows a coin page the reader opens and notifies when it reaches a level", async () => {
    local.set("key", KEY);
    api.stats.mockResolvedValueOnce({
      tokens: { [A]: { mint: A, symbol: "RING", name: null, image: null, liveMcapUsd: 10_000, stats: null } },
    });
    expect(await send(onMessage, { type: "viewing", mint: A }, ringPage)).toEqual({ ok: true });
    expect(local.get("chance")).toMatchObject([{ mint: A, site: "axiom", baseMcapUsd: 10_000 }]);
    // A read 15 s later finds it at 2.2x: a notification that opens it on Axiom.
    vi.useFakeTimers({ now: Date.now() + 16_000, toFake: ["Date"] });
    api.stats.mockResolvedValueOnce({
      tokens: { [A]: { mint: A, symbol: "RING", name: null, image: null, liveMcapUsd: 22_000, stats: null } },
    });
    const answer = (await send(onMessage, { type: "chance" }, panel)) as { coins: { hit: number }[] };
    vi.useRealTimers();
    expect(answer.coins[0]!.hit).toBe(2);
    expect(notices.at(-1)).toMatchObject({
      id: `chance:${A}:2:axiom`,
      title: "Second Chance · RING is 2.2x since you viewed it",
    });
    // Disconnecting forgets the list.
    await send(onMessage, { type: "disconnect" }, panel);
    expect(local.has("chance")).toBe(false);
  });

  it("sends nothing while it is off", async () => {
    local.set("key", KEY);
    local.set("tooltip", { chance: { enabled: false } });
    await send(onMessage, { type: "viewing", mint: B }, ringPage);
    expect(api.stats).not.toHaveBeenCalled();
    expect(local.has("chance")).toBe(false);
  });
});

describe("an admin's pasted wallet", () => {
  it("links and unlinks a valid address through the API, and answers the API's refusal", async () => {
    local.set("key", KEY);
    const wallet = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
    api.buddyLink.mockResolvedValueOnce({ wallets: [wallet] });
    expect(await send(onMessage, { type: "buddyWallet", wallet, link: true }, panel)).toBeNull();
    expect(api.buddyLink).toHaveBeenCalledWith(KEY, wallet);
    api.buddyUnlink.mockResolvedValueOnce({ wallet });
    expect(await send(onMessage, { type: "buddyWallet", wallet, link: false }, panel)).toBeNull();
    expect(api.buddyUnlink).toHaveBeenCalledWith(KEY, wallet);
    // Not an address: never sent.
    api.buddyLink.mockClear();
    expect(await send(onMessage, { type: "buddyWallet", wallet: "nope", link: true }, panel)).toBe(400);
    expect(api.buddyLink).not.toHaveBeenCalled();
    // A reader who isn't an admin: the API's 403 comes back.
    api.buddyLink.mockRejectedValueOnce(new ApiError(403));
    expect(await send(onMessage, { type: "buddyWallet", wallet, link: true }, panel)).toBe(403);
  });
});

describe("sidebar or popout", () => {
  it("opens the panel in its own window once the reader picks it, and brings that one forward", async () => {
    const behavior = vi.spyOn(
      (globalThis as unknown as { chrome: { sidePanel: { setPanelBehavior: () => Promise<void> } } }).chrome
        .sidePanel,
      "setPanelBehavior",
    );
    expect(await send(onMessage, { type: "openAs" }, panel)).toBe("sidebar");
    expect(await send(onMessage, { type: "openAs", mode: "popout" }, panel)).toBe("popout");
    expect(local.get("openAs")).toBe("popout");
    expect(behavior).toHaveBeenLastCalledWith({ openPanelOnActionClick: false });
    chromeMock.windows.create.mockClear();
    chromeMock.windows.update.mockClear();
    await send(onMessage, { type: "popout" }, panel);
    expect(chromeMock.windows.create).toHaveBeenCalledWith(
      expect.objectContaining({ url: `${EXT_URL}panel.html?popout=1`, type: "popup" }),
    );
    // Still open: brought forward, not opened twice.
    await send(onMessage, { type: "popout" }, panel);
    expect(chromeMock.windows.create).toHaveBeenCalledTimes(1);
    expect(chromeMock.windows.update).toHaveBeenCalledWith(50, { focused: true });
    // A tab alone gets a window of its own, beside the panel's.
    chromeMock.windows.create.mockResolvedValueOnce({ id: 60, tabs: [] });
    await send(onMessage, { type: "popout", tab: "chance" }, panel);
    expect(chromeMock.windows.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ url: `${EXT_URL}panel.html?popout=1&tab=chance`, type: "popup" }),
    );
    await send(onMessage, { type: "popout", tab: "chance" }, panel);
    expect(chromeMock.windows.create).toHaveBeenCalledTimes(2);
    expect(chromeMock.windows.update).toHaveBeenLastCalledWith(60, { focused: true });
    // Not a tab: the whole panel's window.
    await send(onMessage, { type: "popout", tab: "nope" as never }, panel);
    expect(chromeMock.windows.create).toHaveBeenCalledTimes(2);
    expect(await send(onMessage, { type: "openAs", mode: "sidebar" }, panel)).toBe("sidebar");
    expect(behavior).toHaveBeenLastCalledWith({ openPanelOnActionClick: true });
  });
});

describe("a key turned away", () => {
  it("marks a 403 on Look up's card refused, as the feed does, not offline", async () => {
    local.set("key", KEY);
    local.delete("refused");
    api.token.mockRejectedValueOnce(new ApiError(403));
    api.bubble.mockRejectedValueOnce(new ApiError(403));
    const answer = (await send(
      onMessage,
      { type: "coin", mint: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU" },
      panel,
    )) as { problem: string | null };
    expect(answer.problem).toBe("refused");
    expect(local.get("refused")).toBe(true);
  });
});

describe("extension audit 2026-12-17", () => {
  const trench = {
    id: undefined,
    origin: "https://trenchscanner.app",
  } as unknown as chrome.runtime.MessageSender;

  it("drops a read that went out for the last account and lands after a new key is handed over", async () => {
    local.set("key", KEY);
    let answerFeed: (v: { tokens: OverlayToken[] }) => void = () => undefined;
    api.feed.mockReturnValueOnce(new Promise((resolve) => (answerFeed = resolve)));
    let refuseBuddy: (e: unknown) => void = () => undefined;
    api.buddy.mockReturnValueOnce(new Promise((_, reject) => (refuseBuddy = reject)));
    const oldFeed = send(onMessage, { type: "feed" }, panel);
    const oldBuddy = send(onMessage, { type: "buddy" }, panel);
    await vi.waitFor(() => expect(api.buddy).toHaveBeenCalled());

    api.me.mockResolvedValue({ wallet: "9zZ9…k2Ab", settings: {}, look: null });
    expect(await send(onMessageExternal, { type: "connect", key: `tsx_${"b".repeat(43)}` }, trench)).toEqual({
      ok: true,
    });
    // The old key's answers land now: its coins aren't the new account's, and its refusal isn't
    // the new key's.
    answerFeed({ tokens: [token({ mint: A })] });
    refuseBuddy(new ApiError(401));
    await oldFeed;
    expect(await oldBuddy).toEqual({ buddy: null, problem: null });
    expect(local.has("refused")).toBe(false);
    api.feed.mockResolvedValue({ tokens: [] });
    expect(await send(onMessage, { type: "lookup", mints: [A] }, ringPage)).toEqual({
      tokens: {},
      problem: null,
    });
  });
});
