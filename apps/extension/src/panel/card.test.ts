// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../shared/settings";
import { token } from "../shared/testToken";
import { verdictFor } from "../shared/verdict";
import { centrePos, imageSources, scorecard, siteUrl, tokenCard } from "./card";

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
  it("shows the move as a multiple with its centred bar, and the peak marked", () => {
    const t = token({ liveMcapUsd: 6_000, modelCalls: [{ ...call, mcapUsd: 4_000, peakMcapUsd: 7_000 }] });
    const card = tokenCard(t, verdictFor(t, DEFAULT_SETTINGS), DEFAULT_SETTINGS);
    expect(card.querySelector(".mult")?.textContent).toBe("1.50x");
    // The alert in the middle, 1.5x a little right of it on the log scale to 10x, the peak past it.
    const fill = card.querySelector<HTMLElement>(".track.centred i.up")!;
    expect([fill.style.left, fill.style.width]).toEqual(["50%", "8.8%"]);
    expect(card.querySelector<HTMLElement>(".track .pk")?.style.left).toBe("62.2%");
    expect(card.querySelector(".portrait .cap")?.textContent).toBe("Sniper v4");
  });
});

describe("Second Chance's centred track (user ask 2026-12-17)", () => {
  it("starts in the middle, falls left in proportion and rises right to 10x", () => {
    expect(centrePos(1)).toBe(0.5);
    expect(centrePos(0.5)).toBe(0.25);
    expect(centrePos(0)).toBe(0);
    expect(centrePos(10)).toBe(1);
    expect(centrePos(40)).toBe(1);
    expect(centrePos(2)).toBeCloseTo(0.65, 2);
    const t = token({ liveMcapUsd: 4_000 });
    const card = tokenCard(t, verdictFor(t, DEFAULT_SETTINGS), DEFAULT_SETTINGS, Date.now(), {
      label: "Viewed at",
      mcapUsd: 8_000,
    });
    const fill = card.querySelector<HTMLElement>(".track.centred i.down")!;
    expect([fill.style.left, fill.style.width]).toEqual(["25%", "25%"]);
  });
});

describe("card pictures (extension audit 2026-12-17)", () => {
  it("shows a picture that loaded before at once when the card is drawn again", () => {
    const t = token({ modelCalls: [call], image: "https://example.com/coin.png" });
    const first = tokenCard(t, verdictFor(t, DEFAULT_SETTINGS), DEFAULT_SETTINGS);
    const box = first.querySelector("img")!.parentElement!;
    expect(box.classList.contains("loaded")).toBe(false);
    first.querySelector("img")!.dispatchEvent(new Event("load"));
    expect(box.classList.contains("loaded")).toBe(true);

    const again = tokenCard(t, verdictFor(t, DEFAULT_SETTINGS), DEFAULT_SETTINGS);
    const img = again.querySelector("img")!;
    const shown = img.parentElement!;
    expect(shown.classList.contains("loaded")).toBe(true);
    // It fails to load this time: the initials show again, and the next card tries afresh.
    img.dispatchEvent(new Event("error"));
    expect(shown.classList.contains("loaded")).toBe(false);
    const third = tokenCard(t, verdictFor(t, DEFAULT_SETTINGS), DEFAULT_SETTINGS);
    expect(third.querySelector("img")!.parentElement!.classList.contains("loaded")).toBe(false);
  });
});
