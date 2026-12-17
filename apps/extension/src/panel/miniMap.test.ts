// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../shared/settings";
import type { OverlayBubbleMap, OverlayMiniMap } from "../shared/types";
import { condense, mapRows, markOf, miniMapBox, packBubbles, RING_SIZE, ringArcs } from "./miniMap";

const holder = (pct: number, extra: Partial<OverlayMiniMap["holders"][number]> = {}) => ({
  pct,
  cluster: null,
  trait: null,
  cex: false,
  creatorTied: false,
  ...extra,
});

const map: OverlayMiniMap = {
  readAt: null,
  holders: [
    holder(9, { cluster: 0 }),
    holder(5, { creatorTied: true }),
    holder(4, { trait: "blockZero", block: 0 }),
    holder(3, { trait: "blockZero", block: 1 }),
    holder(2.5, { trait: "washed" }),
    holder(2, { trait: "empty" }),
    holder(1.5, { cex: true }),
    holder(1),
  ],
  clusters: [{ pct: 9, creatorLinked: false }],
  totals: {
    linkedPct: 30,
    bundledPct: 12,
    kolBundledPct: 5.9,
    top10Pct: 22,
    devTiedPct: null,
    cexFundedPct: 1.5,
    traits: [
      { trait: "washed", count: 1, pct: 2.5 },
      { trait: "blockZero", count: 2, pct: 7 },
      { trait: "empty", count: 1, pct: 2 },
    ],
    blocks: [
      { block: 0, count: 1, pct: 4 },
      { block: 1, count: 1, pct: 3 },
    ],
  },
};

describe("the condensed bubble map", () => {
  it("marks each holder once, the riskiest mark first", () => {
    expect(map.holders.map((h) => markOf(h, map))).toEqual([
      "cl0",
      "dev",
      "b0",
      "b1",
      "washed",
      "empty",
      "cex",
      "plain",
    ]);
    // A creator-linked cluster is the dev's.
    const linked = { ...map, clusters: [{ pct: 9, creatorLinked: true }] };
    expect(markOf(map.holders[0]!, linked)).toBe("dev");
  });

  it("splits the ring by mark in ring order", () => {
    expect(ringArcs(map).map((a) => [a.mark, a.pct])).toEqual([
      ["dev", 5],
      ["cl0", 9],
      ["washed", 2.5],
      ["b0", 4],
      ["b1", 3],
      ["empty", 2],
      ["cex", 1.5],
      ["plain", 1],
    ]);
  });

  it("lists KOL bundles, launch blocks, washed and empty wallets, coloured past the flag limits", () => {
    const rows = mapRows(map, DEFAULT_SETTINGS).map((r) => [r.label, r.pct]);
    expect(rows).toEqual([
      ["Linked", 30],
      ["Bundled", 12],
      ["KOL", 5.9],
      ["Block 0", 4],
      ["Block 1", 3],
      ["Washed", 2.5],
      ["Empty", 2],
      ["CEX", 1.5],
    ]);
    const box = miniMapBox(map, DEFAULT_SETTINGS);
    const drawn = [...box.querySelectorAll(".cr")].map((r) => [
      r.querySelector(".cl")!.textContent,
      r.querySelector("b")!.textContent,
      r.className,
    ]);
    // Linked 30% is past the default 25% limit; KOL has no limit of its own.
    expect(drawn[0]).toEqual(["Linked", "30%", "cr hi"]);
    expect(drawn[2]).toEqual(["KOL", "5.9%", "cr"]);
    expect(box.querySelector(".chead b")?.textContent).toBe("22%");
    expect(box.querySelectorAll(".ring path")).toHaveLength(8);
    expect(box.querySelectorAll(".ring circle:not(.track)")).toHaveLength(8);
  });

  it("counts an older API's map from its own holders", () => {
    const old: OverlayMiniMap = {
      ...map,
      totals: { linkedPct: 30, bundledPct: 12, top10Pct: 22, devTiedPct: 4, cexFundedPct: 0 },
    };
    expect(mapRows(old, DEFAULT_SETTINGS).map((r) => [r.label, r.pct])).toEqual([
      ["Dev", 4],
      ["Linked", 30],
      ["Bundled", 12],
      ["Block 0", 4],
      ["Block 1", 3],
      ["Washed", 2.5],
      ["Empty", 2],
    ]);
  });

  it("says the map is being read, or that there is none", () => {
    expect(miniMapBox(undefined, DEFAULT_SETTINGS).textContent).toBe("Reading the map…");
    expect(miniMapBox(null, DEFAULT_SETTINGS).textContent).toBe("No holder map yet");
  });

  it("places the bubbles inside the ring's hole without overlaps, the same way every time", () => {
    const many: OverlayMiniMap = {
      ...map,
      holders: Array.from({ length: 30 }, (_, i) => holder(12 / (i + 1))),
    };
    const placed = packBubbles(many);
    expect(placed.length).toBe(16);
    const c = RING_SIZE / 2;
    for (const [i, a] of placed.entries()) {
      expect(Math.hypot(a.x - c, a.y - c) + a.r).toBeLessThanOrEqual(43);
      for (const b of placed.slice(i + 1))
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(a.r + b.r);
    }
    expect(packBubbles(many)).toEqual(placed);
  });

  it("condenses a full map as the API does", () => {
    const full: OverlayBubbleMap = {
      mint: "m",
      symbol: null,
      readAt: null,
      scanAt: null,
      top50: false,
      holders: [
        {
          wallet: "a",
          pct: 2,
          cluster: null,
          sameTime: null,
          trait: "blockZero",
          block: 1,
          cex: false,
          creatorTied: false,
        },
        { wallet: "b", pct: 6, cluster: 0, sameTime: null, trait: null, cex: false, creatorTied: false },
      ],
      clusters: [{ funder: "f", pct: 6, count: 1, creatorLinked: false }],
      sameTime: [],
      totals: {
        linkedPct: 6,
        linkedCount: null,
        kolBundledPct: 3,
        bundledPct: 8,
        sameMinutePct: null,
        sameMinuteCount: null,
        cexFundedPct: null,
        cexFundedCount: null,
        devTiedPct: null,
        transferredPct: null,
        transferredCount: null,
        top10Pct: 8,
        traits: [{ trait: "blockZero", count: 1, pct: 2 }],
      },
    };
    const mini = condense(full);
    expect(mini.holders.map((h) => [h.pct, h.block])).toEqual([
      [6, null],
      [2, 1],
    ]);
    expect(mini.holders.every((h) => !("wallet" in h))).toBe(true);
    expect(mini.totals).toMatchObject({ kolBundledPct: 3, blocks: [{ block: 1, count: 1, pct: 2 }] });
  });
});
