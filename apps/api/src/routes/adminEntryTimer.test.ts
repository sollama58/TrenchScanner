// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { describe, expect, it } from "vitest";
import { liveStack, summarizeSide } from "./adminEntryTimer.js";

const o = (returnPct: number, hit: boolean) => ({ returnPct, hit, reason: "floor" });

describe("entry timer report", () => {
  it("sums each side's hit rate and return", () => {
    const s = summarizeSide([
      { won: true, returnPct: 90 },
      { won: false, returnPct: -30 },
    ]);
    expect(s).toMatchObject({ n: 2, wins: 1, hitRate: 0.5, meanReturnPct: 30 });
    expect(summarizeSide([]).hitRate).toBeNull();
  });

  it("sums the stack's layers over the graded calls, a skip counting in the entry layers' pool", () => {
    const live = liveStack([
      { baseline: o(-10, false), exit: o(5, false), entry: null, stack: null },
      { baseline: o(90, true), exit: o(40, true), entry: o(80, true), stack: o(45, true) },
      null,
    ])!;
    expect(live.calls).toBe(2);
    const byName = Object.fromEntries(live.layers.map((l) => [l.name, l]));
    expect(byName.baseline).toMatchObject({ trades: 2, skipped: 0, hitRate: 0.5, meanReturnPct: 40 });
    expect(byName.entry).toMatchObject({ trades: 1, skipped: 1, hitRate: 1, meanReturnPct: 80 });
    expect(byName.stack!.totalReturnPct).toBe(45);
    expect(liveStack([null])).toBeNull();
  });
});
