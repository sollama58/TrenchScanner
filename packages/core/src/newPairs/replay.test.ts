import { describe, expect, it } from "vitest";
import { buildMark, compactFeatures, dueMarks } from "./replay.js";
import { DAY, HOUR } from "./score.js";

describe("marks", () => {
  it("are due once a day passes, within 12 hours, and only once", () => {
    expect(dueMarks(DAY - 1)).toEqual([]);
    expect(dueMarks(DAY + HOUR)).toEqual([1]);
    expect(dueMarks(DAY + 13 * HOUR)).toEqual([]);
    expect(dueMarks(DAY + HOUR, { 1: { at: 1 } })).toEqual([]);
    expect(dueMarks(7 * DAY)).toEqual([7]);
  });

  it("store features compactly", () => {
    expect(compactFeatures({ a: 1.234567, b: null, c: true, d: false, e: 0, f: Number.NaN })).toEqual({
      a: 1.235,
      c: true,
      e: 0,
    });
    const m = buildMark({
      at: 5,
      ageMs: 25 * HOUR,
      score: 40,
      rugged: false,
      features: { top10: 12.3456 },
      holders: 10,
      mcap: null,
      liquidity: 3,
    });
    expect(m).toEqual({
      at: 5,
      ageH: 25,
      score: 40,
      rugged: false,
      holders: 10,
      mcap: null,
      liquidity: 3,
      f: { top10: 12.35 },
    });
  });
});
