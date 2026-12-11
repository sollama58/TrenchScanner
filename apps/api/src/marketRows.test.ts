import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketRow } from "@trenchscanner/core";
import { createMarketRows, MARKET_ROWS_TAIL_MS, MARKET_ROWS_WHOLE_EVERY_MS } from "./marketRows.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function row(at: Date, token: string, hit2x: boolean | null): MarketRow {
  return {
    at,
    token,
    hit2x,
    hit4x: null,
    hit10x: null,
    disqualified: null,
    fillWin: null,
    simReturnPct: null,
    openReturnPct: null,
  };
}

describe("createMarketRows", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the whole span once, then only the tail still being graded", async () => {
    const start = Date.now();
    const old = row(new Date(start - 10 * DAY), "old", true);
    const table: MarketRow[] = [old, row(new Date(start - HOUR), "young", null)];
    const reads: Date[] = [];
    const market = createMarketRows((since) => {
      reads.push(since);
      return Promise.resolve(table.filter((r) => r.at >= since));
    });

    const first = await market(new Date(start - 30 * DAY));
    expect(first?.map((r) => r.token).sort()).toEqual(["old", "young"]);
    expect(reads).toHaveLength(1);
    expect(reads[0]!.getTime()).toBeLessThan(start - 30 * DAY);

    // The young row is graded, a new one arrives, and an old one is regraded.
    table[1] = row(table[1]!.at, "young", true);
    table.push(row(new Date(start + 60_000), "new", null));
    table[0] = row(old.at, "old", false);

    // Past the cache's stale window but inside the whole-read interval: a tail read.
    vi.setSystemTime(start + MARKET_ROWS_WHOLE_EVERY_MS - 60_000);
    await market(new Date(Date.now() - 7 * DAY));
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    // waitFor moves the fake clock a little.
    expect(Date.now() - reads[1]!.getTime() - MARKET_ROWS_TAIL_MS).toBeLessThan(1_000);
    await vi.waitFor(async () => {
      const rows = await market(new Date(Date.now() - 30 * DAY + 60_000));
      const by = new Map(rows!.map((r) => [r.token, r.hit2x]));
      // The tail's rows are current; the old row keeps its held verdict until the next whole read.
      expect([...by.keys()].sort()).toEqual(["new", "old", "young"]);
      expect(by.get("young")).toBe(true);
      expect(by.get("old")).toBe(true);
    });

    // After the interval the whole span is read again, and the regrade shows.
    vi.setSystemTime(start + MARKET_ROWS_WHOLE_EVERY_MS + 10 * 60_000);
    await market(new Date(Date.now() - 7 * DAY));
    await vi.waitFor(() => expect(reads).toHaveLength(3));
    expect(reads[2]!.getTime()).toBeLessThan(Date.now() - 30 * DAY);
    await vi.waitFor(async () => {
      const rows = await market(new Date(Date.now() - 30 * DAY + 60_000));
      expect(rows!.find((r) => r.token === "old")?.hit2x).toBe(false);
      expect(rows).toHaveLength(3);
    });
  });

  it("answers null for a window wider than the span", async () => {
    const market = createMarketRows(() => Promise.resolve([]));
    expect(await market(new Date(Date.now() - 31 * DAY))).toBeNull();
  });
});
