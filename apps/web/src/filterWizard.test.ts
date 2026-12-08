import { describe, expect, it } from "vitest";
import type { Filter, FilterInput } from "./api";
import { SAFETY_CEILINGS } from "./filterFields";
import {
  SAFETY_PRESETS,
  applySafetyLevel,
  draftProblem,
  filterRates,
  rankFilters,
  safetyLevel,
} from "./filterWizard";

const base = {
  name: "Cats",
  mcapMin: 8_000,
  mcapMax: 60_000,
  minTokenAgeMinutes: 0.5,
  maxTokenAgeMinutes: null,
  excludeCriticalRiskFlags: true,
  ...SAFETY_PRESETS.standard,
} as unknown as FilterInput;

const rec = (graded: number, won2x: number) => ({
  trackRecord: graded === 0 ? null : { graded, won2x, won4x: 0, won10x: 0, tenXGraded: graded },
});

describe("safety levels", () => {
  it("reads a new filter's ceilings as Standard", () => {
    expect(SAFETY_PRESETS.standard.maxTop10HolderPct).toBe(SAFETY_CEILINGS.maxTop10HolderPct);
    expect(safetyLevel(base)).toBe("standard");
  });
  it("applies Strict and recognises it", () => {
    const strict = applySafetyLevel(base, "strict");
    expect(safetyLevel(strict)).toBe("strict");
    expect(strict.maxTop10HolderPct).toBeLessThan(SAFETY_CEILINGS.maxTop10HolderPct);
  });
  it("turns custom once any line moves", () => {
    expect(safetyLevel({ ...base, maxLargestHolderPct: 9 })).toBe("custom");
    expect(safetyLevel({ ...base, excludeCriticalRiskFlags: false })).toBe("custom");
  });
  it("keeps every Strict value within the screen's ceilings", () => {
    for (const [k, v] of Object.entries(SAFETY_PRESETS.strict)) {
      expect(v).toBeLessThanOrEqual(SAFETY_CEILINGS[k as keyof typeof SAFETY_CEILINGS]);
    }
  });
});

describe("draftProblem", () => {
  it("passes a complete draft", () => expect(draftProblem(base)).toBeNull());
  it("sends a nameless draft to the first step", () =>
    expect(draftProblem({ ...base, name: "  " })?.step).toBe("look"));
  it("catches an empty or upside-down market cap", () => {
    expect(draftProblem({ ...base, mcapMin: Number.NaN })?.step).toBe("market");
    expect(draftProblem({ ...base, mcapMin: 70_000 })?.step).toBe("market");
  });
  it("catches a min age above the max", () =>
    expect(draftProblem({ ...base, minTokenAgeMinutes: 10, maxTokenAgeMinutes: 5 })?.step).toBe("market"));
});

describe("rankFilters", () => {
  it("ranks graded filters by 2x rate, then the warming-up ones by graded count", () => {
    const list = [
      { id: "a", ...rec(20, 8) },
      { id: "b", ...rec(4, 4) },
      { id: "c", ...rec(30, 18) },
      { id: "d", ...rec(0, 0) },
      { id: "e", ...rec(6, 1) },
    ] as unknown as Filter[];
    const out = rankFilters(list, 10);
    expect(out.map((r) => [r.filter.id, r.rank])).toEqual([
      ["c", 1],
      ["a", 2],
      ["e", null],
      ["b", null],
      ["d", null],
    ]);
  });
  it("gives no rates before any graded alert", () => {
    expect(filterRates({ trackRecord: null })).toEqual({
      graded: 0,
      rate2x: null,
      rate4x: null,
      rate10x: null,
    });
  });
});

describe("preview helpers", () => {
  it("strips the name, look and switches from the criteria", async () => {
    const { previewCriteria } = await import("./filterWizard");
    const c = previewCriteria({
      ...base,
      color: "#ff0000",
      icon: "flame",
      isActive: true,
      shareOnLeaderboard: true,
    });
    expect(c).not.toHaveProperty("name");
    expect(c).not.toHaveProperty("color");
    expect(c).toHaveProperty("mcapMin", 8_000);
  });
  it("says what it couldn't check", async () => {
    const { uncheckedText } = await import("./filterWizard");
    expect(uncheckedText([])).toBeNull();
    expect(uncheckedText(["excludeCriticalRiskFlags", "narrativeKeywords"])).toMatch(
      /RugCheck flag and keywords/,
    );
  });
});
