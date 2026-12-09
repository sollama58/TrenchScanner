import { describe, expect, it } from "vitest";
import type { StackLayerView } from "./adminEntryExitView";
import { entryExamFigures, layerBars, ptsText, seatRows, stackHeadline } from "./tradingModelsView";

const layer = (name: StackLayerView["name"], meanReturnPct: number | null, trades = 100): StackLayerView => ({
  name,
  trades,
  skipped: 0,
  hitRate: null,
  hitLower: null,
  hitUpper: null,
  meanReturnPct,
  returnHalfWidthPct: 2,
  totalReturnPct: 0,
});

describe("the Trading Models page", () => {
  it("heads with the full stack against the ladder on the same calls", () => {
    const stack = {
      coins: 864,
      entryModel: true,
      learnedTrader: false,
      layers: [layer("baseline", -9.84), layer("entry", -2.85), layer("exit", -3), layer("stack", 5.19, 205)],
    };
    const h = stackHeadline(stack)!;
    expect(h.stack.meanReturnPct).toBe(5.19);
    expect(h.ladder.meanReturnPct).toBe(-9.84);
    expect(h.lift).toBe(15);
    expect(stackHeadline(null)).toBeNull();
    expect(stackHeadline({ ...stack, layers: [layer("stack", 1)] })).toBeNull();
  });

  it("draws the layers on one scale centred on break-even", () => {
    const bars = layerBars([layer("baseline", -10), layer("stack", 5), layer("entry", null)]);
    expect(bars.map((b) => [b.layer.name, b.left, b.width, b.loss])).toEqual([
      ["baseline", 0, 50, true],
      ["stack", 50, 25, false],
      ["entry", 50, 0, false],
    ]);
    // Small returns don't fill the track: the scale is at least 5% either way.
    expect(layerBars([layer("stack", 1)])[0]!.width).toBe(10);
    expect(layerBars(null)).toEqual([]);
  });

  it("lists each alert model best stack first, with its gain over the ladder", () => {
    const rows = seatRows([
      { seat: "a", name: "Trees", calls: 40, layers: [layer("baseline", -12), layer("stack", 3, 20)] },
      { seat: "b", name: null, calls: 90, layers: [layer("baseline", -5), layer("stack", 8, 50)] },
      { seat: "c", name: "Quiet", calls: 5, layers: [layer("baseline", -1), layer("stack", null, 0)] },
    ]);
    expect(rows.map((r) => [r.name, r.ladder, r.stack, r.stackTrades, r.lift])).toEqual([
      ["b", -5, 8, 50, 13],
      ["Trees", -12, 3, 20, 15],
      ["Quiet", -1, null, 0, null],
    ]);
    expect(seatRows(null)).toEqual([]);
  });

  it("reads the entry model's exam", () => {
    expect(
      entryExamFigures({
        coins: 200,
        baseWins: 40,
        baseReturnPct: -4,
        buys: 50,
        buyWins: 12,
        buyReturnPct: 6,
      }),
    ).toEqual({ coins: 200, buys: 50, buyShare: 0.25, baseReturnPct: -4, buyReturnPct: 6 });
    expect(entryExamFigures({ coins: 0 })).toMatchObject({
      buyShare: null,
      baseReturnPct: null,
      buyReturnPct: null,
    });
    expect(entryExamFigures(null)).toBeNull();
  });

  it("writes a gap in points", () => {
    expect(ptsText(5.24)).toBe("+5.2 pts");
    expect(ptsText(-1)).toBe("-1.0 pts");
    expect(ptsText(null)).toBe("–");
  });
});
