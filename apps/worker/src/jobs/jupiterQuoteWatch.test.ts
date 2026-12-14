import { describe, expect, it } from "vitest";
import type { FreshQuote } from "@trenchscanner/core";
import {
  DEGRADED_MIN_RUN_MS,
  JupiterQuoteWatch,
  offCurveCount,
  quotesDegraded,
} from "./jupiterQuoteWatch.js";

const quote = (priceUsd: number, holderCount?: number): FreshQuote => ({
  priceUsd,
  marketCapUsd: priceUsd * 1e9,
  fetchedAt: new Date(0),
  ...(holderCount === undefined ? {} : { holderCount }),
});
const read = (n: number, withHolders: number, price = 1e-5) =>
  new Map(Array.from({ length: n }, (_, i) => [`m${i}`, quote(price, i < withHolders ? 50 : undefined)]));

describe("quotesDegraded", () => {
  it("calls a read degraded when most quotes lack holder counts, and says nothing on a few", () => {
    expect(quotesDegraded([...read(10, 10).values()])).toBe(false);
    expect(quotesDegraded([...read(10, 6).values()])).toBe(false);
    expect(quotesDegraded([...read(10, 5).values()])).toBe(true);
    expect(quotesDegraded([...read(4, 0).values()])).toBeNull();
  });
});

describe("offCurveCount", () => {
  it("measures each quote against the batch's median curve scale", () => {
    const pairs = [1, 1, 1, 1.3, 0.7].map((m, i) => ({ quoteUsd: 2 * (i + 1) * m, curve: i + 1 }));
    expect(offCurveCount(pairs)).toEqual({ priced: 5, off: 2 });
    expect(offCurveCount(pairs.slice(0, 2))).toBeNull();
  });
});

describe("JupiterQuoteWatch", () => {
  it("records a run of degraded reads once it has lasted, extends it, and ends it on a whole read", async () => {
    const written: { startedAt: Date; endedAt: Date }[] = [];
    const watch = new JupiterQuoteWatch(
      async (span) => void written.push(span),
      () => null,
    );
    const t0 = 1_000_000;
    expect(await watch.note(read(10, 0), t0)).toBeNull();
    expect(await watch.note(read(10, 1), t0 + DEGRADED_MIN_RUN_MS - 1)).toBeNull();
    expect(await watch.note(read(10, 0), t0 + DEGRADED_MIN_RUN_MS)).toEqual({
      startedAt: new Date(t0),
      endedAt: new Date(t0 + DEGRADED_MIN_RUN_MS),
    });
    await watch.note(read(10, 0), t0 + 2 * DEGRADED_MIN_RUN_MS);
    expect(written.map((s) => s.endedAt.getTime())).toEqual([
      t0 + DEGRADED_MIN_RUN_MS,
      t0 + 2 * DEGRADED_MIN_RUN_MS,
    ]);
    expect(written.every((s) => s.startedAt.getTime() === t0)).toBe(true);
    // Whole again: the run ends, and the next bad read starts a new one.
    expect(await watch.note(read(10, 10), t0 + 3 * DEGRADED_MIN_RUN_MS)).toBeNull();
    expect(await watch.note(read(10, 0), t0 + 4 * DEGRADED_MIN_RUN_MS)).toBeNull();
    expect(written).toHaveLength(2);
    // A short blip, a too-small read and a failed write record nothing and throw nothing.
    const failing = new JupiterQuoteWatch(
      () => Promise.reject(new Error("db down")),
      () => null,
    );
    await failing.note(read(10, 0), t0);
    await expect(failing.note(read(10, 0), t0 + DEGRADED_MIN_RUN_MS)).resolves.not.toBeNull();
    expect(await failing.note(read(3, 0), t0 + 2 * DEGRADED_MIN_RUN_MS)).toBeNull();
  });

  it("counts the reads, the quotes without holders and the quotes off their curve", async () => {
    const watch = new JupiterQuoteWatch(
      async () => {},
      (mint) => (mint === "m4" ? 2 : 1),
    );
    await watch.note(read(5, 3), 0);
    expect(watch.takeStats()).toEqual({
      reads: 1,
      degradedReads: 0,
      quotes: 5,
      withoutHolders: 2,
      curvePriced: 5,
      offCurve: 1,
      curveAnchored: 0,
    });
    expect(watch.takeStats().reads).toBe(0);
  });
});
