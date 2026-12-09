import { describe, expect, it } from "vitest";
import { pathAgreement, tapePathRows, type TapePathTrade } from "./tapePath.js";

const T0 = Date.UTC(2026, 10, 1);
const buy = (sec: number, sol: number, price: number): TapePathTrade => [
  T0 + sec * 1_000,
  1,
  sol,
  sol / price,
];
const sell = (sec: number, sol: number, price: number): TapePathTrade => [
  T0 + sec * 1_000,
  -1,
  sol,
  sol / price,
];

describe("tape path", () => {
  it("folds trades to one row a second: the second's volume-weighted price, net SOL and trade count", () => {
    const out = tapePathRows([buy(10, 1, 2), buy(10.5, 3, 4), sell(12, 2, 3)], T0, T0 + 60_000)!;
    expect(out.startAt).toBe(T0 + 10_000);
    expect(out.rows).toHaveLength(2);
    // 4 SOL for 0.5 + 0.75 tokens.
    expect(out.rows[0]!.price).toBeCloseTo(4 / 1.25);
    expect(out.rows[0]).toMatchObject({ sec: 0, netSol: 4, changes: 2 });
    expect(out.rows[1]).toMatchObject({ sec: 2, netSol: -2, changes: 1 });
  });

  it("opens on the last trade before the window, as the starting state", () => {
    const out = tapePathRows(
      [buy(-50, 1, 1), buy(-30, 1, 1.5), buy(5, 1, 2), buy(9, 1, 2.2)],
      T0,
      T0 + 60_000,
    )!;
    expect(out.startAt).toBe(T0 - 30_000);
    expect(out.rows[0]).toMatchObject({ sec: 0, price: 1.5, changes: 0 });
    expect(out.rows.map((r) => r.sec)).toEqual([0, 35, 39]);
  });

  it("drops a price far off its neighbours' and anything malformed or past the window", () => {
    const trades: TapePathTrade[] = [];
    for (let s = 0; s < 20; s++) trades.push(buy(s, 1, 1 + s / 100));
    trades.push(buy(7.5, 1, 100));
    trades.push([T0 + 8_000, 2, 1, 1], [T0 + 9_000, 1, 0, 1], [T0 + 9_500, 1, Number.NaN, 1]);
    trades.push(buy(90, 1, 1.5));
    const out = tapePathRows(trades, T0, T0 + 60_000)!;
    expect(out.rows.every((r) => r.price < 2)).toBe(true);
    expect(out.rows.map((r) => r.changes).reduce((a, b) => a + b, 0)).toBe(20);
  });

  it("is null with fewer than two rows", () => {
    expect(tapePathRows([buy(1, 1, 1)], T0, T0 + 60_000)).toBeNull();
    expect(tapePathRows([], T0, T0 + 60_000)).toBeNull();
  });
});

describe("path agreement", () => {
  it("compares the two paths' returns at each horizon both reach", () => {
    const a = [
      { sec: 0, rel: 1 },
      { sec: 100, rel: 2 },
      { sec: 400, rel: 2 },
    ];
    const b = [
      { sec: 0, rel: 1 },
      { sec: 90, rel: 2.2 },
      { sec: 200, rel: 1.9 },
    ];
    const [d60, d150, d300] = pathAgreement(a, b, [60, 150, 300]);
    expect(d60).toBe(0);
    expect(d150).toBeCloseTo(Math.abs(Math.log(2) - Math.log(2.2)));
    // b ends before 300 s.
    expect(d300).toBeNull();
  });
});
