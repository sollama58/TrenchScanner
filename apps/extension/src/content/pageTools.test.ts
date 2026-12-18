// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { holderTags } from "../shared/holders";
import { HolderMarks, holderNamed } from "./holderMarks";
import { clampGeometry, defaultGeometry, dragged, MapTab } from "./mapTab";
import { Toasts, toastNode } from "./toasts";
import { findTabStrip, isTokenPage, pageMint } from "./tokenPage";
import { poolsOf } from "./coinPools";
import { DEFAULT_SETTINGS } from "../shared/settings";
import { token } from "../shared/testToken";
import { cleanTooltip, colorsOf, DEFAULT_COLORS, lighter, signalLook, toastPartOn } from "../shared/tooltip";

const A = "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN";
const B = "So11111111111111111111111111111111111111112";
const call = (model: string, odds: number) => ({
  model,
  name: model,
  tier: "high",
  confidence: 70,
  calibratedPct: odds,
  at: new Date().toISOString(),
  mcapUsd: 5_000,
});

describe("a coin's page", () => {
  it("is told by its path, and its coin by the links naming it most", () => {
    expect(isTokenPage("axiom", `/meme/${A}`)).toBe(true);
    expect(isTokenPage("axiom", "/pulse")).toBe(false);
    expect(isTokenPage("terminal", `/trade/solana/${A}`)).toBe(true);
    document.body.innerHTML = `<a href="https://solscan.io/token/${A}">s</a><a href="https://pump.fun/coin/${A}">p</a>
      <a href="https://solscan.io/token/${B}">a trade of another coin</a>`;
    expect(pageMint(document, "axiom", "/meme/11111111111111111111111111111112")).toBe(A);
    // The path names a coin the page links to: that is the page's coin.
    expect(pageMint(document, "axiom", `/meme/${B}`)).toBe(B);
    expect(pageMint(document, "gmgn", `/sol/token/ref_${B}`)).toBe(B);
  });

  it("is the coin whose pool the page's address names, whatever the page links to more (user report 2026-12-08)", () => {
    // A's Pump.fun bonding curve and PumpSwap pool (packages/core venueAccounts.ts gives the same).
    const curve = "EzPGYC6yjRobeVbACwFLBCzdW2zoYoiELZkXBxgmMrMf";
    const pool = "DLMZT1u76yfpURwPVQD1e3rcnWnqEeFRhW4JtAx9s5Dj";
    expect(poolsOf(A)).toEqual([curve, pool]);
    const copy = (mint: string) => `<button id="button-copy-address-context-${mint}">c</button>`;
    // The header names A once; a trending bar and a watchlist name B three times.
    document.body.innerHTML = copy(A) + copy(B) + copy(B) + `<a href="https://solscan.io/token/${B}">s</a>`;
    expect(pageMint(document, "terminal", `/trade/solana/${curve}`)).toBe(A);
    expect(pageMint(document, "terminal", `/trade/solana/${pool}`)).toBe(A);
    expect(pageMint(document, "axiom", `/meme/${pool}`)).toBe(A);
    // Another launchpad's pool: the links decide, leaving out other coins' rows.
    const other = "11111111111111111111111111111112";
    document.body.innerHTML =
      copy(A) +
      [1, 2, 3].map(() => `<a href="/trade/solana/${curve}"><span>${copy(B)}</span></a>`).join("") +
      `<div data-trenches-item="x">${copy(B)}${copy(B)}</div>`;
    expect(pageMint(document, "terminal", `/trade/solana/${other}`)).toBe(A);
  });

  it("finds the site's tab strip by its Top Traders tab", () => {
    document.body.innerHTML = `<div id="strip"><button>Trades</button><button>Holders (5)</button><button><span>Top Traders</span></button></div>`;
    expect(findTabStrip(document)?.id).toBe("strip");
    document.body.innerHTML = `<p>Top Traders</p>`;
    expect(findTabStrip(document)).toBeNull();
  });
});

describe("on-page alerts", () => {
  function toasts(over: object = {}) {
    const prefs = cleanTooltip({ toast: { enabled: true, ...over } });
    return new Toasts(
      "axiom",
      { alerts: async () => null, totals: async () => null },
      prefs,
      DEFAULT_SETTINGS,
    );
  }
  const shown = () => document.querySelectorAll("trench-overlay-toasts").length;

  it("are off unless turned on", () => {
    expect(cleanTooltip(null).toast.enabled).toBe(false);
  });

  it("take the feed already there as seen, and show only new alerts that pass", async () => {
    document.documentElement.querySelectorAll("trench-overlay-toasts").forEach((n) => n.remove());
    const t = toasts({ minOdds: 30 });
    t.receive([token({ mint: A, modelCalls: [call("first", 50)] })]);
    expect(shown()).toBe(0);
    t.receive([token({ mint: B, modelCalls: [call("weak", 10)] })]);
    await Promise.resolve();
    expect(shown()).toBe(0);
    t.receive([token({ mint: B, modelCalls: [call("strong", 60)] })]);
    await new Promise((r) => setTimeout(r, 0));
    expect(shown()).toBe(1);
  });

  it("toast a coin once, however many models and filters call it", () => {
    const t = toasts();
    const show = vi.spyOn(t as unknown as { show: () => Promise<void> }, "show").mockResolvedValue();
    t.receive([token({ mint: A, modelCalls: [call("old", 50)] })]);
    t.receive([
      token({ mint: A, modelCalls: [call("old", 50), call("later", 70)] }),
      token({ mint: B, modelCalls: [call("one", 40), call("two", 60)] }),
    ]);
    expect(show).toHaveBeenCalledTimes(1);
    t.receive([token({ mint: B, modelCalls: [call("one", 40), call("two", 60), call("three", 80)] })]);
    expect(show).toHaveBeenCalledTimes(1);
  });
});

describe("alert toast looks (user ask 2026-12-18)", () => {
  const alert = {
    token: token({ symbol: "GORK", name: "Gork the Grok" }),
    kind: "model" as const,
    label: "Sharpshooter",
    mcap: 11_000,
  };

  it("default to Ticket with no extra parts, and keep a stored look", () => {
    const d = cleanTooltip(null).toast;
    expect(d.look).toBe("ticket");
    expect(d.parts.order.filter((p) => toastPartOn(p, d.parts))).toEqual([]);
    expect(cleanTooltip({ toast: { look: "banner" } }).toast.look).toBe("banner");
    expect(cleanTooltip({ toast: { look: "<b>" } }).toast.look).toBe("ticket");
  });

  it("each show the logo, ticker, name, who called it and the market cap at the alert", () => {
    for (const look of ["ticket", "hud", "pill", "banner"] as const) {
      const node = toastNode(alert, look, []);
      expect(node.classList.contains(look)).toBe(true);
      expect(node.querySelector(".avatar")).not.toBeNull();
      expect(node.textContent).toContain("GORK");
      expect(node.textContent).toContain("Gork the Grok");
      expect(node.textContent).toContain("Sharpshooter");
      expect(node.textContent).toContain("$11.0K");
    }
    const classic = toastNode(alert, "classic", []);
    expect(classic.querySelector(".avatar")).toBeNull();
    expect(classic.textContent).toContain("MODEL");
  });

  it("write token text as text, and add the parts line only when parts are on", () => {
    const hostile = { ...alert, token: token({ symbol: "<img src=x>", name: "<b>x</b>" }) };
    const node = toastNode(hostile, "banner", [{ text: "41% 2x", level: "ok" }]);
    expect(node.querySelector("b, img:not(.avatar img)")).toBeNull();
    expect(node.textContent).toContain("<b>x</b>");
    expect(node.querySelector(".parts")?.textContent).toBe("41% 2x");
    expect(toastNode(alert, "ticket", []).querySelector(".parts")).toBeNull();
  });
});

describe("on-page alerts across tabs (user report 2026-12-17)", () => {
  it("show only when this tab wins the coin's claim, and never for a stale alert", async () => {
    document.documentElement.querySelectorAll("trench-overlay-toasts").forEach((n) => n.remove());
    const claimed = new Set<string>();
    const claim = async (key: string) => !claimed.has(key) && !!claimed.add(key);
    const make = () =>
      new Toasts(
        "axiom",
        { alerts: async () => null, totals: async () => null, claim },
        cleanTooltip({ toast: { enabled: true } }),
        DEFAULT_SETTINGS,
      );
    const [one, two] = [make(), make()];
    one.receive([]);
    two.receive([]);
    one.receive([token({ mint: A, modelCalls: [call("m", 50)] })]);
    two.receive([token({ mint: A, modelCalls: [call("m", 50)] })]);
    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelectorAll("trench-overlay-toasts").length).toBe(1);

    const show = vi.spyOn(two as unknown as { show: () => Promise<void> }, "show").mockResolvedValue();
    const old = { ...call("m", 50), at: new Date(Date.now() - 10 * 60_000).toISOString() };
    two.receive([token({ mint: B, modelCalls: [old] })]);
    expect(show).not.toHaveBeenCalled();
  });
});

describe("on-page alerts' memory", () => {
  it("forgets alerts the feed stopped listing hours ago, and never toasts one still listed twice", () => {
    const t = new Toasts(
      "axiom",
      { alerts: async () => null, totals: async () => null },
      cleanTooltip({ toast: { enabled: true } }),
      DEFAULT_SETTINGS,
    );
    const show = vi.spyOn(t as unknown as { show: () => Promise<void> }, "show").mockResolvedValue();
    const t0 = 1_000_000_000_000;
    t.receive([token({ mint: A, modelCalls: [call("old", 50)] })], t0);
    t.receive([token({ mint: B, modelCalls: [call("new", 50)] })], t0 + 60_000);
    expect(show).toHaveBeenCalledTimes(1);
    expect(t.remembered).toBe(4);
    // B stays listed for 8 hours; A left the feed at once.
    for (let h = 1; h <= 8; h++)
      t.receive([token({ mint: B, modelCalls: [call("new", 50)] })], t0 + h * 3_600_000);
    expect(t.remembered).toBe(2);
    expect(show).toHaveBeenCalledTimes(1);
  });
});

describe("colours", () => {
  it("take only plain hex, and fall back to the defaults", () => {
    const prefs = cleanTooltip({ colors: { model: "#123ABC", filter: "red;}body{x:y", risk: 5 } });
    expect(prefs.colors).toEqual({ model: "#123abc" });
    expect(colorsOf(prefs).filter).toBe(DEFAULT_COLORS.filter);
  });
});

describe("holder markers", () => {
  const W1 = "2Q3jYQWWzkfZotYMyxzAFwfpFT5RhhBvGS3mk8P7PryF";
  const W2 = "bwamJzztZsepfkteWRChggmXuiiCQvpLqPietdNfSXa";
  const map = {
    mint: A,
    symbol: "RING",
    readAt: null,
    scanAt: null,
    top50: true,
    holders: [
      {
        wallet: W1,
        pct: 4.2,
        cluster: 0,
        sameTime: null,
        trait: "sniper" as const,
        cex: false,
        creatorTied: true,
      },
      { wallet: W2, pct: 1.1, cluster: null, sameTime: null, trait: null, cex: false, creatorTied: false },
    ],
    clusters: [{ funder: B, pct: 6, count: 3, creatorLinked: true }],
    sameTime: [],
    totals: {} as never,
  };

  it("names a holder by its full address or a short form only it fits", () => {
    const holders = new Map(map.holders.map((h) => [h.wallet, h]));
    expect(holderNamed(W1, holders)).toBe(W1);
    expect(holderNamed("2Q3j…PryF", holders)).toBe(W1);
    expect(holderNamed("2Q3jY...7PryF", holders)).toBe(W1);
    expect(holderNamed("zzzz…PryF", holders)).toBeNull();
    expect(holderTags(map.holders[0]!, map, DEFAULT_COLORS).map((t) => t.text)).toEqual([
      "C1",
      "SNPR",
      "DEV",
    ]);
    expect(holderTags(map.holders[1]!, map, DEFAULT_COLORS)).toEqual([]);
  });

  it("tags Block 0 and Block 1 snipers apart (user ask 2026-12-08)", () => {
    const plain = map.holders[1]!;
    const tag = (block: 0 | 1 | null | undefined) =>
      holderTags({ ...plain, trait: "blockZero", block }, map, DEFAULT_COLORS).map((t) => t.text);
    expect(tag(0)).toEqual(["B0"]);
    expect(tag(1)).toEqual(["B1"]);
    // An API from before it said which block.
    expect(tag(undefined)).toEqual(["B0/1"]);
  });

  it("marks the page's holders the map knows of, opens the map from a marker, and goes when turned off", async () => {
    vi.useFakeTimers();
    history.pushState({}, "", `/sol/token/${A}`);
    document.body.innerHTML = `<div class="holders">
      <div class="row"><a id="w1" href="https://solscan.io/account/${W1}">2Q3j…PryF</a><span>4.2%</span></div>
      <div class="row"><span id="w2">bwam…fSXa</span><span>1.1%</span></div></div>`;
    const openMap = vi.fn();
    const marks = new HolderMarks("gmgn", cleanTooltip({}), { holders: async () => map, openMap });
    marks.start();
    await vi.advanceTimersByTimeAsync(700);
    const chip = document.getElementById("w1")!.firstElementChild!;
    expect(chip.tagName).toBe("TRENCH-OVERLAY-HOLDER");
    // A plain holder gets nothing.
    expect(document.getElementById("w2")!.firstElementChild).toBeNull();
    expect(document.querySelectorAll("trench-overlay-holder")).toHaveLength(1);
    marks.applyPrefs(cleanTooltip({ holderMarks: { enabled: false } }));
    await vi.advanceTimersByTimeAsync(700);
    expect(document.querySelectorAll("trench-overlay-holder")).toHaveLength(0);
    marks.stop();
    expect(openMap).not.toHaveBeenCalled();
    history.pushState({}, "", "/");
    vi.useRealTimers();
  });

  it("puts one chip per wallet per row, above the address and inside it (user reports 2026-12-08)", async () => {
    vi.useFakeTimers();
    history.pushState({}, "", `/sol/token/${A}`);
    // An explorer icon link before the address, and the address as text: one chip, on the text.
    // The same wallet in the trades list further down is another spot, with its own chip.
    document.body.innerHTML = `<div class="holders">
      <div class="row"><span class="cell"><a id="icon" href="https://solscan.io/account/${W1}"><img alt=""></a>
        <span id="addr">2Q3j…PryF</span></span><span>4.2%</span></div></div>
      <section><div><div><div><div><div class="trade"><span id="trade">2Q3j…PryF</span></div></div></div></div></div></section>`;
    const marks = new HolderMarks("gmgn", cleanTooltip({}), { holders: async () => map, openMap: vi.fn() });
    marks.start();
    await vi.advanceTimersByTimeAsync(700);
    expect(document.getElementById("icon")!.firstElementChild?.tagName).not.toBe("TRENCH-OVERLAY-HOLDER");
    expect(document.getElementById("addr")!.firstElementChild?.tagName).toBe("TRENCH-OVERLAY-HOLDER");
    expect(document.getElementById("trade")!.firstElementChild?.tagName).toBe("TRENCH-OVERLAY-HOLDER");
    expect(document.querySelectorAll("trench-overlay-holder")).toHaveLength(2);
    marks.stop();
    history.pushState({}, "", "/");
    vi.useRealTimers();
  });

  it("puts the tags just before a name that clips its overflow, so they aren't cut off", async () => {
    vi.useFakeTimers();
    history.pushState({}, "", `/sol/token/${A}`);
    document.body.innerHTML = `<div class="row"><span id="cut" style="overflow: hidden; text-overflow: ellipsis">2Q3j…PryF</span></div>`;
    const marks = new HolderMarks("gmgn", cleanTooltip({}), { holders: async () => map, openMap: vi.fn() });
    marks.start();
    await vi.advanceTimersByTimeAsync(700);
    const cut = document.getElementById("cut")!;
    expect(cut.firstElementChild).toBeNull();
    expect(cut.previousElementSibling?.tagName).toBe("TRENCH-OVERLAY-HOLDER");
    marks.stop();
    history.pushState({}, "", "/");
    vi.useRealTimers();
  });

  it("reads the next coin's map at once when the page changes coin during a read", async () => {
    // Chart audit 2026-10-29: the first coin's late answer held the next coin's markers back 60 s.
    vi.useFakeTimers();
    history.pushState({}, "", `/sol/token/${A}`);
    document.body.innerHTML = `<div class="holders"><a id="w1" href="https://solscan.io/account/${W1}">2Q3j…PryF</a></div>`;
    const answers: ((m: typeof map) => void)[] = [];
    const reads: string[] = [];
    const holders = (mint: string) => {
      reads.push(mint);
      return new Promise<typeof map>((resolve) => answers.push(resolve));
    };
    const marks = new HolderMarks("gmgn", cleanTooltip({}), { holders, openMap: vi.fn() });
    marks.start();
    await vi.advanceTimersByTimeAsync(700);
    expect(reads).toEqual([A]);
    // The page moves to coin B while A's map is still being read.
    history.pushState({}, "", `/sol/token/${B}`);
    await vi.advanceTimersByTimeAsync(1_100);
    answers[0]!(map);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(reads).toEqual([A, B]);
    answers[1]!({ ...map, mint: B });
    await vi.advanceTimersByTimeAsync(700);
    expect(document.getElementById("w1")!.firstElementChild?.tagName).toBe("TRENCH-OVERLAY-HOLDER");
    marks.stop();
    history.pushState({}, "", "/");
    vi.useRealTimers();
  });
});

describe("the bubble map tab", () => {
  it("stays open while the site redraws for the next coin, and closes off the coin pages", async () => {
    // Chart audit 2026-10-29: one look that found no coin mid-navigation closed the map.
    vi.useFakeTimers();
    const chromeBefore = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: { getURL: (path: string) => `chrome-extension://x/${path}` },
    };
    const header = (mint: string) =>
      `<a href="https://solscan.io/token/${mint}">s</a><a href="https://pump.fun/coin/${mint}">p</a>`;
    const frame = () => document.querySelector("trench-overlay-map") !== null;
    history.pushState({}, "", `/meme/${B}`);
    document.body.innerHTML = header(A);
    const tab = new MapTab("axiom", cleanTooltip({}));
    tab.start();
    await vi.advanceTimersByTimeAsync(1_100);
    tab.show();
    expect(frame()).toBe(true);
    // The site takes the old coin's page down before it draws the next one.
    history.pushState({}, "", `/meme/${A}`);
    document.body.innerHTML = "<div>Loading…</div>";
    await vi.advanceTimersByTimeAsync(1_100);
    expect(frame()).toBe(true);
    document.body.innerHTML = header(B);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(frame()).toBe(true);
    // Off the coin pages the map closes.
    history.pushState({}, "", "/pulse");
    await vi.advanceTimersByTimeAsync(1_100);
    expect(frame()).toBe(false);
    tab.stop();
    (globalThis as { chrome?: unknown }).chrome = chromeBefore;
    history.pushState({}, "", "/");
    vi.useRealTimers();
  });
});

describe("the coin window (user ask 2026-12-08)", () => {
  it("moves by its bar, resizes from any edge, and stays on screen", () => {
    const start = { x: 500, y: 100, w: 460, h: 600, folded: false };
    expect(dragged(start, null, -40, 20)).toMatchObject({ x: 460, y: 120, w: 460, h: 600 });
    expect(dragged(start, "se", 100, -50)).toMatchObject({ x: 500, y: 100, w: 560, h: 550 });
    // From the left or top, the opposite edge stays put.
    expect(dragged(start, "nw", 60, 40)).toMatchObject({ x: 560, y: 140, w: 400, h: 560 });
    // Never smaller than its minimum.
    expect(dragged(start, "w", 400, 0)).toMatchObject({ w: 320, x: 640 });
    // Dragged off the screen, its title bar stays reachable; too big, it fits.
    expect(clampGeometry({ ...start, x: 5_000, y: -50 }, 1400, 900)).toMatchObject({ x: 1304, y: 0 });
    expect(clampGeometry({ ...start, w: 3_000, h: 3_000 }, 1400, 900)).toMatchObject({ w: 1384, h: 884 });
    expect(defaultGeometry(1400, 900)).toEqual({ x: 924, y: 72, w: 460, h: 640, folded: false });
  });

  it("opens by itself on a coin's page, and stays closed for a coin the reader closed it on", async () => {
    vi.useFakeTimers();
    const chromeBefore = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: { getURL: (path: string) => `chrome-extension://x/${path}` },
      storage: { local: { get: async () => ({}), set: async () => undefined } },
    };
    const header = (mint: string) => `<a href="https://solscan.io/token/${mint}">s</a>`;
    const open = () => document.querySelector("trench-overlay-map") !== null;
    history.pushState({}, "", `/meme/${B}`);
    document.body.innerHTML = header(A);
    const tab = new MapTab("axiom", cleanTooltip({}));
    tab.start();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(open()).toBe(true);
    // The tab closes it, as the window's × does: it stays closed on this coin.
    (tab as unknown as { toggle(): void }).toggle();
    expect(open()).toBe(false);
    document.body.innerHTML = header(A) + "<p>redraw</p>";
    await vi.advanceTimersByTimeAsync(1_100);
    expect(open()).toBe(false);
    // The next coin opens it again.
    history.pushState({}, "", `/meme/${A}`);
    document.body.innerHTML = header(B);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(open()).toBe(true);
    tab.stop();
    // Off, it never opens by itself; a holder marker still opens it.
    const manual = new MapTab("axiom", cleanTooltip({ mapTab: { enabled: true, autoOpen: false } }));
    manual.start();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(open()).toBe(false);
    manual.show();
    expect(open()).toBe(true);
    manual.stop();
    (globalThis as { chrome?: unknown }).chrome = chromeBefore;
    history.pushState({}, "", "/");
    vi.useRealTimers();
  });

  it("minimizes to a square in the corner, kept across reloads and followed by other tabs", async () => {
    vi.useFakeTimers();
    const chromeBefore = (globalThis as { chrome?: unknown }).chrome;
    let stored: Record<string, unknown> = {
      coinWindow: { axiom: { x: 100, y: 80, w: 500, h: 600, folded: true } },
    };
    const listeners: Array<(c: Record<string, { newValue?: unknown }>, area: string) => void> = [];
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: { getURL: (path: string) => `chrome-extension://x/${path}` },
      storage: {
        local: {
          get: async () => stored,
          set: async (items: Record<string, unknown>) => {
            stored = { ...stored, ...items };
            for (const l of listeners) l({ coinWindow: { newValue: items.coinWindow } }, "local");
          },
        },
        onChanged: {
          addListener: (l: (typeof listeners)[number]) => listeners.push(l),
          removeListener: (l: (typeof listeners)[number]) => listeners.splice(listeners.indexOf(l), 1),
        },
      },
    };
    history.pushState({}, "", `/meme/${B}`);
    document.body.innerHTML = `<a href="https://solscan.io/token/${A}">s</a>`;
    const host = () => document.querySelector<HTMLElement>("trench-overlay-map");
    const tab = new MapTab("axiom", cleanTooltip({}));
    tab.start();
    await vi.advanceTimersByTimeAsync(1_100);
    // Minimized before the reload: it comes back as the corner square, not where it was.
    expect(host()?.classList.contains("folded")).toBe(true);
    expect(host()?.style.right).toBe("16px");
    expect(host()?.style.width).toBe("52px");
    // Another tab opens it: this one follows, to the saved place and size.
    listeners[0]?.(
      { coinWindow: { newValue: { axiom: { x: 100, y: 80, w: 500, h: 600, folded: false } } } },
      "local",
    );
    expect(host()?.classList.contains("folded")).toBe(false);
    expect(host()?.style.left).toBe("100px");
    expect(host()?.style.width).toBe("500px");
    // The tab of a minimized window opens it rather than closing it, and that is saved.
    (tab as unknown as { setFolded(f: boolean): void }).setFolded(true);
    await vi.advanceTimersByTimeAsync(0);
    expect((stored.coinWindow as { axiom: { folded: boolean } }).axiom.folded).toBe(true);
    (tab as unknown as { toggle(): void }).toggle();
    await vi.advanceTimersByTimeAsync(0);
    expect(host()?.classList.contains("folded")).toBe(false);
    expect((stored.coinWindow as { axiom: { folded: boolean } }).axiom.folded).toBe(false);
    tab.stop();
    expect(listeners).toHaveLength(0);
    (globalThis as { chrome?: unknown }).chrome = chromeBefore;
    history.pushState({}, "", "/");
    vi.useRealTimers();
  });
});

describe("each model's and filter's own ring", () => {
  it("takes the picked colour and effect over the kind's, the model's first", () => {
    const prefs = cleanTooltip({
      signals: {
        "model:rules": { color: "#112233", effect: "pulse", name: "Rules" },
        "filter:f1": { color: "#445566", effect: "sparkle" },
        "filter:bad key!": { color: "#000000" },
        "model:x": { effect: "explode" },
      },
    });
    expect(Object.keys(prefs.signals).sort()).toEqual(["filter:f1", "model:rules"]);
    const both = signalLook(prefs, "rules", "f1");
    expect(both.colors.model).toBe("#112233");
    expect(both.colors.filter).toBe("#445566");
    expect(both.effect).toBe("pulse");
    expect(signalLook(prefs, null, "f1").effect).toBe("sparkle");
    const plain = signalLook(prefs, "other", null);
    expect(plain.colors.model).toBe(DEFAULT_COLORS.model);
    expect(plain.effect).toBe("none");
    expect(lighter("#000000")).toBe("#737373");
  });
});
