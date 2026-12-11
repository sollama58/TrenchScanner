import { describe, expect, it } from "vitest";
import { ageText, baseChart, baseLength, flagText, launchpadName, outcomeNote, scoreNote } from "./newPairs";

describe("New Pairs display helpers", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  it("says a token's age from its graduation", () => {
    expect(ageText("2026-12-07T11:15:00Z", now)).toBe("45m");
    expect(ageText("2026-12-07T05:00:00Z", now)).toBe("7h");
    expect(ageText("2026-12-04T08:00:00Z", now)).toBe("3d 4h");
    expect(ageText("2026-12-05T12:00:00Z", now)).toBe("2d");
    // A clock slightly behind never shows a negative age
    expect(ageText("2026-12-07T12:01:00Z", now)).toBe("0m");
  });
  it("names launchpads and flags", () => {
    expect(launchpadName("meteora-dbc")).toBe("Meteora DBC");
    expect(launchpadName("Bags")).toBe("Bags");
    expect(launchpadName(null)).toBe("Other");
    expect(flagText("bundle")).toBe("Bundled supply");
    expect(flagText("unknown")).toBe("unknown");
  });
  it("says what a score rests on", () => {
    expect(scoreNote({ scoreState: "holders_pending", confidence: 0.4 })).toBe(
      "Market data only: the top-holder check has not run yet. Confidence 40%.",
    );
    expect(scoreNote({ scoreState: "full", confidence: null })).toBe("Market and top-holder data.");
  });
});

describe("Admin New Pairs blocklist", () => {
  it("reads one name a line, dropping blanks and edge spaces", async () => {
    const { namesFromText } = await import("./tabs/AdminNewPairs");
    expect(namesFromText(" UOX \n\nAmerican Crypto Reserve\n  ")).toEqual(["UOX", "American Crypto Reserve"]);
  });
});

describe("the Base score's display", () => {
  const H = 3_600_000;
  const t0 = Date.UTC(2026, 11, 1);
  const points = [
    { t: t0, price: 1, holders: 100 },
    { t: t0 + H, price: 10, holders: 150 },
    ...Array.from({ length: 48 }, (_, i) => ({
      t: t0 + (2 + i) * H,
      price: 2 + (i % 2) * 0.4,
      holders: 200 + i,
    })),
  ];
  const base = {
    startedAt: new Date(t0 + 2 * H).toISOString(),
    hours: 47,
    low: 2,
    high: 2.4,
    stage: "basing" as const,
  };

  it("draws the base as a box inside the chart and the last price as its dot", () => {
    const g = baseChart(points, base, { w: 400, h: 100, pad: 0 });
    expect(g.price.startsWith("M0.0 ")).toBe(true);
    expect(g.holders).not.toBeNull();
    expect(g.box!.x).toBeCloseTo((2 / 49) * 400, 0);
    expect(g.box!.x + g.box!.w).toBeCloseTo(400, 0);
    expect(g.box!.y).toBeGreaterThan(0);
    expect(g.box!.y + g.box!.h).toBeLessThanOrEqual(100);
    expect(g.last!.x).toBe(400);
  });

  it("can start at the launch peak, and draws nothing without two prices", () => {
    const g = baseChart(points, base, { w: 400, h: 100, pad: 0, fromPeak: true });
    expect(g.box!.x).toBeGreaterThan(0);
    expect(baseChart(points.slice(0, 1), base, { w: 400, h: 100 }).price).toBe("");
  });

  it("says a base's length in hours under a day and days after", () => {
    expect(baseLength(18)).toBe("18h");
    expect(baseLength(103)).toBe("4.3d");
  });
});

describe("the runner model's line", () => {
  it("says how many bases have played out and how many ran", () => {
    expect(outcomeNote(undefined)).toMatch(/training example/);
    expect(outcomeNote({ open: 1, win: 0, loss: 0, expired: 0, gone: 0 })).toBe(
      "1 base being followed, none played out yet.",
    );
    expect(outcomeNote({ open: 40, win: 3, loss: 5, expired: 11, gone: 1 })).toBe(
      "20 bases have played out, 3 ran 2x (15%). 40 still being followed.",
    );
  });
});
