// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../shared/settings";
import { token } from "../shared/testToken";
import { verdictFor } from "../shared/verdict";
import { imageSources, scorecard, siteUrl, tokenCard } from "./card";

const A = "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN";
const call = {
  model: "m1",
  name: "Sniper v4",
  tier: "high",
  confidence: 74,
  calibratedPct: 41,
  at: new Date().toISOString(),
  mcapUsd: 4_000,
};

describe("panel cards", () => {
  it("links each enabled site's token page on fixed hosts", () => {
    expect(siteUrl("axiom", A)).toBe(`https://axiom.trade/t/${A}`);
    expect(siteUrl("terminal", A)).toBe(`https://trade.padre.gg/trade/solana/${A}`);
    expect(siteUrl("gmgn", A)).toBe(`https://gmgn.ai/sol/token/${A}`);

    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.sites.gmgn = false;
    const t = token({ modelCalls: [call] });
    const card = tokenCard(t, verdictFor(t, settings), settings);
    const hrefs = [...card.querySelectorAll("a")].map((a) => a.href);
    expect(hrefs).toEqual([
      `https://axiom.trade/t/${A}`,
      `https://trade.padre.gg/trade/solana/${A}`,
      `https://trenchscanner.app/?token=${A}`,
    ]);
    for (const a of card.querySelectorAll("a")) expect(a.rel).toBe("noopener noreferrer");
    expect(card.className).toBe("card model");
    expect(card.textContent).toContain("Sniper v4 · 41% like it 2x");
    // The name sits up top; the address is a copy button at the bottom right.
    expect(card.querySelector(".top .full")?.textContent).toBe("Ring Coin");
    expect(card.querySelector(".foot .end > .ca")?.textContent).toBe("6p6x…GiPN");
    // Alerted at $4K, now $5.1K: green.
    expect(card.querySelector(".line .r")?.className).toBe("r up");
  });

  it("copies the whole address and colours a fall red", async () => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: (text: string) => ((copied = text), Promise.resolve()) },
      configurable: true,
    });
    const t = token({ modelCalls: [{ ...call, mcapUsd: 9_000 }] });
    const card = tokenCard(t, verdictFor(t, DEFAULT_SETTINGS), DEFAULT_SETTINGS);
    const ca = card.querySelector<HTMLButtonElement>(".ca")!;
    ca.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(copied).toBe(A);
    expect(ca.textContent).toBe("Copied");
    expect(card.querySelector(".line .r")?.className).toBe("r down");
  });

  it("loads images over https only, smallest first", () => {
    const pump = "2qEHjDLDLbuBgRYvsxhc5D6uDWAivNFZGan56P1tpump";
    expect(imageSources(token({ image: null }), 64)).toEqual([]);
    expect(imageSources(token({ image: "http://x.test/a.png" }), 64)).toEqual([]);
    expect(imageSources(token({ image: "javascript:alert(1)" }), 64)).toEqual([]);
    expect(
      imageSources(token({ image: "https://cdn.dexscreener.com/cms/images/a?width=800&height=800" }), 64),
    ).toEqual([
      "https://cdn.dexscreener.com/cms/images/a?width=64&height=64&quality=80",
      "https://cdn.dexscreener.com/cms/images/a?width=800&height=800",
    ]);
    expect(imageSources(token({ mint: pump, image: null }), 64)).toEqual([
      `https://images.pump.fun/coin-image/${pump}?variant=64x64`,
    ]);
  });

  it("never parses token text as HTML, and gives a bad address no links", () => {
    const evil = '<img src=x onerror="alert(1)">';
    const t = token({
      mint: "not a mint/../../evil",
      symbol: evil,
      filterMatches: [{ filterId: "f", filterName: evil, at: new Date().toISOString(), mcapUsd: null }],
      ai: { decision: "buy", probability2x: 0.6, reasoning: evil, at: new Date().toISOString() },
    });
    const card = tokenCard(t, verdictFor(t, DEFAULT_SETTINGS), DEFAULT_SETTINGS);
    expect(card.querySelector("img")).toBeNull();
    expect(card.querySelectorAll("a")).toHaveLength(0);
    expect(card.querySelector(".ca")).toBeNull();
    expect(card.textContent).toContain(evil);
  });
});

describe("the lookup and the card's safety line (user ask 2026-10-25)", () => {
  it("reads a coin from an address or a link, and lists its tagged top holders", async () => {
    const { coinFrom, holderList } = await import("./coin");
    const { poolsOf } = await import("../content/coinPools");
    const mint = "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN";
    expect(coinFrom(` ${mint} `)).toEqual({ mint });
    expect(coinFrom(`https://axiom.trade/t/${mint}`)).toEqual({ mint });
    expect(coinFrom(`https://gmgn.ai/sol/token/${mint}`)).toEqual({ mint });
    // Axiom's /meme/ and Terminal's links name a pool: the coin it belongs to when the panel knows
    // it, else the pool, never looked up as if it were the coin (bug scan 2026-12-16).
    const curve = poolsOf(mint)[0]!;
    expect(coinFrom(`https://axiom.trade/meme/${curve}?chain=sol`, [mint])).toEqual({ mint });
    expect(coinFrom(`https://trade.padre.gg/trade/solana/${curve}`, [mint])).toEqual({ mint });
    expect(coinFrom(`https://axiom.trade/meme/${curve}?chain=sol`)).toEqual({ pool: curve });
    expect(coinFrom("not a coin")).toBeNull();
    const map = {
      mint,
      holders: [
        {
          wallet: mint,
          pct: 1.5,
          cluster: null,
          sameTime: null,
          trait: null,
          cex: false,
          creatorTied: false,
        },
        {
          wallet: mint,
          pct: 4.2,
          cluster: 0,
          sameTime: null,
          trait: "sniper",
          cex: false,
          creatorTied: true,
        },
      ],
      clusters: [{ count: 3, pct: 9, creatorLinked: true }],
    } as unknown as import("../shared/types").OverlayBubbleMap;
    const rows = [...holderList(map, { risk: "#f00", mid: "#ff0", link: "#00f" }).children];
    expect(rows.map((r) => r.textContent)).toEqual(["6p6x…GiPNC1SNPRDEV4.20%", "6p6x…GiPN1.50%"]);
  });

  it("says the safety verdict on the card, and why it fails", () => {
    const failing = tokenCard(
      token({ safety: { passed: false, reasons: ["top 10 holders own 52%"], at: "" } }),
      verdictFor(token(), DEFAULT_SETTINGS),
      DEFAULT_SETTINGS,
    );
    expect(failing.textContent).toContain("Safety screenFailed");
    expect(failing.querySelector(".safety-why")?.textContent).toBe("Top 10 holders own 52%.");
  });
});

describe("the alerts' scorecard", () => {
  it("counts graded wins (2x in 15 minutes before the stop), the ones still grading, the best and the median", () => {
    const at = (mcapUsd: number, peakMcapUsd: number | undefined, live: number, win?: boolean | null) =>
      token({
        symbol: `X${mcapUsd}`,
        liveMcapUsd: live,
        modelCalls: [{ ...call, mcapUsd, peakMcapUsd, win }],
      });
    // The first peaked at 3x but too late or after the stop: a miss, not a win.
    const box = scorecard([
      at(4_000, 12_000, 5_000, false),
      at(10_000, 25_000, 9_000, true),
      at(8_000, undefined, 4_000, null),
    ])!;
    const cells = [...box.querySelectorAll(".stat")].map((c) => c.textContent);
    expect(cells).toEqual(["1 of 2 won2x in 15m · 1 grading · median peak 2.5x", "3.0xbest peak, X4000"]);
    expect(box.querySelector(".ring")?.textContent).toBe("1/2");
    // Nothing graded yet (or an API from before the verdict): said so, not "0 won".
    const fresh = scorecard([at(4_000, 9_000, 5_000)])!;
    expect(fresh.querySelector(".ring")?.textContent).toBe("…");
    expect(fresh.querySelector(".stat b")?.textContent).toBe("1 alert grading");
    expect(scorecard([token()])).toBeNull();
  });
});

describe("the HUD card", () => {
  it("shows the move as a multiple with its bar to the 2x goal, and the peak marked", () => {
    const t = token({ liveMcapUsd: 6_000, modelCalls: [{ ...call, mcapUsd: 4_000, peakMcapUsd: 7_000 }] });
    const card = tokenCard(t, verdictFor(t, DEFAULT_SETTINGS), DEFAULT_SETTINGS);
    expect(card.querySelector(".mult")?.textContent).toBe("1.50x");
    expect(card.querySelector<HTMLElement>(".track i")?.style.width).toBe("75%");
    expect(card.querySelector<HTMLElement>(".track .pk")?.style.left).toBe("87.5%");
    expect(card.querySelector(".portrait .cap")?.textContent).toBe("Sniper v4");
    // No mini map box unless the list asks for one.
    expect(card.querySelector(".mini")).toBeNull();
  });

  it("draws the mini bubble map, or says it is being read", () => {
    const t = token({ modelCalls: [call] });
    const reading = tokenCard(
      t,
      verdictFor(t, DEFAULT_SETTINGS),
      DEFAULT_SETTINGS,
      Date.now(),
      undefined,
      undefined,
      {
        map: undefined,
      },
    );
    expect(reading.querySelector(".mini")?.textContent).toBe("Reading the map…");
    const map = {
      readAt: null,
      holders: [
        { pct: 9, cluster: 0, trait: null, cex: false, creatorTied: false },
        { pct: 4, cluster: null, trait: "sniper" as const, cex: false, creatorTied: false },
        { pct: 2, cluster: null, trait: null, cex: true, creatorTied: false },
      ],
      clusters: [{ pct: 9, creatorLinked: false }],
      totals: { linkedPct: 30, bundledPct: 12, top10Pct: 22, devTiedPct: null, cexFundedPct: 2 },
    };
    const card = tokenCard(
      t,
      verdictFor(t, DEFAULT_SETTINGS),
      DEFAULT_SETTINGS,
      Date.now(),
      undefined,
      undefined,
      {
        map,
      },
    );
    expect(card.querySelectorAll(".mini circle")).toHaveLength(3);
    const stats = [...card.querySelectorAll(".mini .ms")].map((r) => [r.textContent, r.className]);
    // Linked 30% is past the default 25% limit; Dev tied has no number.
    expect(stats[0]).toEqual(["Linked30%", "ms hi"]);
    expect(stats[3]).toEqual(["Dev tied–", "ms"]);
  });
});

describe("packBubbles", async () => {
  const { packBubbles } = await import("./miniMap");
  it("places every bubble inside the box without overlaps, the same way every time", () => {
    const holders = Array.from({ length: 30 }, (_, i) => ({
      pct: 12 / (i + 1),
      cluster: null,
      trait: null,
      cex: false,
      creatorTied: false,
    }));
    const map = { readAt: null, holders, clusters: [], totals: {} } as unknown as Parameters<
      typeof packBubbles
    >[0];
    const placed = packBubbles(map);
    expect(placed.length).toBeGreaterThan(20);
    for (const [i, a] of placed.entries()) {
      expect(a.x - a.r).toBeGreaterThanOrEqual(0);
      expect(a.y + a.r).toBeLessThanOrEqual(76);
      for (const b of placed.slice(i + 1))
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(a.r + b.r);
    }
    expect(packBubbles(map)).toEqual(placed);
  });
});
