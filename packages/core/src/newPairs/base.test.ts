import { describe, expect, it } from "vitest";
import { findBase, scoreBase, type BasePoint } from "./base.js";
import { HOUR } from "./score.js";

const NOW = Date.UTC(2026, 11, 11, 12);

/** Hourly points ending at NOW: a launch pump, a dump, then `baseH` hours in a range. */
function series(opts: {
  baseH: number;
  width: number;
  tighten?: number;
  holders?: [number, number];
  tail?: (i: number) => number;
  tailH?: number;
}): BasePoint[] {
  const { baseH, width, tighten = 0, holders = [500, 1000], tail, tailH = 0 } = opts;
  const pumpH = 12;
  const dumpH = 12;
  const n = pumpH + dumpH + baseH + tailH;
  const pts: BasePoint[] = [];
  for (let i = 0; i < n; i++) {
    let price: number;
    if (i < pumpH) price = 1 + 9 * (i / pumpH);
    else if (i < pumpH + dumpH) price = 10 - 8.5 * ((i - pumpH) / dumpH);
    else if (i < pumpH + dumpH + baseH) {
      const t = (i - pumpH - dumpH) / baseH;
      const amp = (width / 2) * (1 - tighten * t);
      price = 1.2 * (1 + amp * Math.sin(i / 2));
    } else price = (tail as (k: number) => number)(i - pumpH - dumpH - baseH);
    pts.push({
      at: NOW - (n - 1 - i) * HOUR,
      price,
      holders: Math.round(holders[0] + ((holders[1] - holders[0]) * i) / (n - 1)),
    });
  }
  return pts;
}

const last = (p: BasePoint[]) => p[p.length - 1] as BasePoint;
const input = (points: BasePoint[], extra: Partial<Parameters<typeof scoreBase>[0]> = {}) => ({
  points,
  price: last(points).price,
  holders: last(points).holders,
  health: 0.8,
  now: NOW,
  ...extra,
});

describe("findBase", () => {
  it("finds the range after the dump and leaves the launch move out", () => {
    const pts = series({ baseH: 96, width: 0.3 });
    const b = findBase(pts, NOW);
    expect(b).not.toBeNull();
    // Settled 6 hours back: 90 of the 96 base hours, plus the last dump hour or two that fit
    expect(b!.hours).toBeGreaterThanOrEqual(88);
    expect(b!.hours).toBeLessThan(100);
    expect(b!.hi / b!.lo - 1).toBeLessThanOrEqual(0.6);
  });

  it("has none under a day in a range", () => {
    expect(findBase(series({ baseH: 20, width: 0.3 }), NOW)).toBeNull();
  });

  it("has none while price is still trending", () => {
    const pts = Array.from({ length: 96 }, (_, i) => ({
      at: NOW - (95 - i) * HOUR,
      price: 1.04 ** i,
      holders: 100,
    }));
    expect(findBase(pts, NOW)).toBeNull();
  });
});

describe("scoreBase", () => {
  it("scores a long, tightening base with holders arriving above a short loose one", () => {
    const good = scoreBase(input(series({ baseH: 120, width: 0.3, tighten: 0.6, holders: [500, 1200] })));
    const weak = scoreBase(input(series({ baseH: 40, width: 0.4, holders: [500, 520] })));
    expect(good).not.toBeNull();
    expect(weak).not.toBeNull();
    expect(good!.score).toBeGreaterThan(weak!.score + 20);
    expect(good!.stage).toBe("coiled");
    expect(weak!.stage).toBe("basing");
    expect(good!.holderGrowth).toBeGreaterThan(0.5);
    expect(good!.contraction).toBeGreaterThan(0.35);
  });

  it("calls a move 10% over the top a breakout and 2x the middle a run", () => {
    // The base tops out at 1.2 × 1.15 = 1.38 with its middle at 1.2
    const up = (to: number) =>
      series({ baseH: 96, width: 0.3, tailH: 4, tail: (k) => 1.38 * (1 + ((to - 1) * (k + 1)) / 4) });
    expect(scoreBase(input(up(1.2)))!.stage).toBe("breaking");
    expect(scoreBase(input(up(1.9)))!.stage).toBe("ran");
  });

  it("drops a base whose price fell 30% under its low", () => {
    const pts = series({ baseH: 96, width: 0.3, tailH: 4, tail: () => 0.6 });
    expect(scoreBase(input(pts))).toBeNull();
  });

  it("scales with health and reads volume fading when it is stored", () => {
    const pts = series({ baseH: 96, width: 0.3, tighten: 0.5 });
    const healthy = scoreBase(input(pts, { health: 1 }))!;
    const sick = scoreBase(input(pts, { health: 0 }))!;
    expect(sick.score).toBeCloseTo(healthy.score * 0.4, 0);
    const quiet = scoreBase(input(pts, { volume6h: 1_000, volume24h: 20_000 }))!;
    const loud = scoreBase(input(pts, { volume6h: 10_000, volume24h: 20_000 }))!;
    expect(quiet.terms.dryUp).toBe(1);
    expect(loud.terms.dryUp).toBe(0);
    expect(healthy.terms.dryUp).toBeUndefined();
  });
});
