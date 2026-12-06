import { afterEach, describe, expect, it, vi } from "vitest";
import { PUMP_SUPPLY_TOKENS } from "@trenchscanner/core";
import { secondsInput, setSecondsClient } from "./candles.js";
import { SOURCE_PRIORITY } from "../tokenCandles.js";

const MINT = "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R";
const PAIR = "8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj";
const row = (s: number, price: number) => [s, price, price * 1.2, price * 0.9, price * 1.1, 5];
const page = (rows: unknown[]) => ({ data: { attributes: { ohlcv_list: rows } } });
const lookup = () =>
  Promise.resolve({
    pump: false,
    token: { launchpad: null, launchedAt: null, pairAddress: PAIR, quoteMint: null },
  });

afterEach(() => setSecondsClient(null));

describe("the chart's one-second page (CoinGecko Analyst key)", () => {
  it("is nothing without the key", async () => {
    await expect(secondsInput(MINT, 1, lookup)).resolves.toBeNull();
  });

  it("reads the coin's pair as 1-second bars on the supply now, under the tapes and over the stream", async () => {
    const poolSecondCandles = vi.fn(() => Promise.resolve(page([row(1_000, 1e-6), row(1_003, 2e-6)])));
    setSecondsClient({ poolSecondCandles });
    const input = await secondsInput(MINT, 0.5, lookup);
    expect(poolSecondCandles).toHaveBeenCalledWith(PAIR, MINT, expect.any(Number));
    expect(input).toMatchObject({
      res: 1,
      coverFrom: 1_000_000,
      coverTo: 1_004_000,
      priority: SOURCE_PRIORITY.seconds,
    });
    expect(input!.bars.map((b) => b.t)).toEqual([1_000_000, 1_003_000]);
    expect(input!.bars[0]!.o).toBeCloseTo(1e-6 * PUMP_SUPPLY_TOKENS * 0.5);
    expect(SOURCE_PRIORITY.seconds).toBeGreaterThan(SOURCE_PRIORITY.stream);
    expect(SOURCE_PRIORITY.seconds).toBeLessThan(SOURCE_PRIORITY.tape);
  });

  it("shares one read between the coin's readers for a few seconds", async () => {
    const poolSecondCandles = vi.fn(() => Promise.resolve(page([row(1_000, 1e-6)])));
    setSecondsClient({ poolSecondCandles });
    await Promise.all([secondsInput(MINT, 1, lookup), secondsInput(MINT, 1, lookup)]);
    await secondsInput(MINT, 1, lookup);
    expect(poolSecondCandles).toHaveBeenCalledTimes(1);
  });

  it("answers without it when CoinGecko fails or has no bars", async () => {
    setSecondsClient({ poolSecondCandles: () => Promise.reject(new Error("429")) });
    await expect(secondsInput(MINT, 1, lookup)).resolves.toBeNull();
    setSecondsClient({ poolSecondCandles: () => Promise.resolve(page([])) });
    await expect(secondsInput(MINT, 1, lookup)).resolves.toBeNull();
  });
});
