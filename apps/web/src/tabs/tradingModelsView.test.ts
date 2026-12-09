import { describe, expect, it } from "vitest";
import type { StackLayerView } from "./adminEntryExitView";
import {
  barSpan,
  centredBar,
  exitHeadline,
  ptsText,
  seatRows,
  sellBars,
  type TradingModels,
} from "./tradingModelsView";

const summary = (meanReturnPct: number) => ({
  trades: 100,
  meanReturnPct,
  profitable: 40,
  exits: { stop_loss: 60 },
});
const layer = (name: StackLayerView["name"], meanReturnPct: number | null): StackLayerView => ({
  name,
  trades: 10,
  skipped: 0,
  hitRate: null,
  hitLower: null,
  hitUpper: null,
  meanReturnPct,
  returnHalfWidthPct: 2,
  totalReturnPct: 0,
});
const exit = (
  over: Partial<NonNullable<TradingModels["exit"]>> = {},
): NonNullable<TradingModels["exit"]> => ({
  trainedAt: "2026-12-09T00:25:00Z",
  trainTrades: 2600,
  testTrades: 864,
  plansTried: 972,
  plan: {},
  learner: { cut: null },
  test: { tuned: summary(-3.04), learned: summary(-2), ladder: summary(-9.84), fdsaDefault: null },
  rolling: null,
  seats: null,
  ...over,
});

describe("the Trading Models page", () => {
  it("heads with the rule against the ladder, the learned trader only when its run kept it", () => {
    const h = exitHeadline(exit())!;
    expect(h.exit.meanReturnPct).toBe(-3.04);
    expect(h.learned).toBe(false);
    expect(h.lift).toBe(6.8);
    const kept = exitHeadline(exit({ learner: { cut: 0.7 } }))!;
    expect(kept.exit.meanReturnPct).toBe(-2);
    expect(kept.learned).toBe(true);
    expect(exitHeadline(null)).toBeNull();
  });

  it("lists the ways of selling, ladder first", () => {
    expect(sellBars(exit().test).map((b) => [b.id, b.summary.meanReturnPct])).toEqual([
      ["ladder", -9.84],
      ["rule", -3.04],
      ["learned", -2],
    ]);
    expect(sellBars({ tuned: null, learned: null, ladder: null, fdsaDefault: null })).toEqual([]);
  });

  it("draws bars centred on break-even on one scale of at least 5%", () => {
    expect(barSpan([-10, 4, null])).toBe(10);
    expect(barSpan([1])).toBe(5);
    expect(centredBar(-10, 10)).toEqual({ left: 0, width: 50, loss: true });
    expect(centredBar(5, 10)).toEqual({ left: 50, width: 25, loss: false });
    expect(centredBar(null, 10)).toEqual({ left: 50, width: 0, loss: false });
  });

  it("lists each alert model best exit return first, with its gain over the ladder", () => {
    const rows = seatRows([
      { seat: "a", name: "Trees", calls: 40, layers: [layer("baseline", -12), layer("exit", -3)] },
      { seat: "b", name: null, calls: 90, layers: [layer("baseline", -5), layer("exit", 2)] },
      { seat: "c", name: "Quiet", calls: 5, layers: [layer("baseline", -1)] },
    ]);
    expect(rows.map((r) => [r.name, r.ladder, r.exit, r.lift])).toEqual([
      ["b", -5, 2, 7],
      ["Trees", -12, -3, 9],
      ["Quiet", -1, null, null],
    ]);
    expect(seatRows(null)).toEqual([]);
  });

  it("writes a gap in points", () => {
    expect(ptsText(5.24)).toBe("+5.2 pts");
    expect(ptsText(-1)).toBe("-1.0 pts");
    expect(ptsText(null)).toBe("–");
  });
});
