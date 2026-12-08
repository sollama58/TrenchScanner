import { describe, expect, it } from "vitest";
import type { ModelProfile } from "./api";
import { STYLES, styleOf } from "./modelStyle";

const profile = (goal: ModelProfile["goal"], method: ModelProfile["method"]): ModelProfile => ({
  goal,
  goalText: "",
  reads: "",
  decides: "",
  method,
  waitsFor: null,
  aimsToCallPct: null,
  memoryDays: null,
});

describe("styleOf", () => {
  it("reads the goal first", () => {
    expect(styleOf(profile("catch", "trees")).name).toBe("Wide Net");
    expect(styleOf(profile("2x", "two-step")).name).toBe("Sharpshooter");
    expect(styleOf(profile("10x", "trees")).name).toBe("Big Game");
    expect(styleOf(profile("moonshot", "trees")).name).toBe("Moonshot");
    expect(styleOf(profile("safe", "trees")).name).toBe("Safe Play");
  });

  it("then the method, for models that aim for profit", () => {
    expect(styleOf(profile("return", "forest")).name).toBe("Crowd Vote");
    expect(styleOf(profile("return", "two-step")).name).toBe("Rug Filter");
    expect(styleOf(profile("return", "story")).name).toBe("Hype Reader");
    expect(styleOf(profile("return", "regression")).name).toBe("Number Cruncher");
    expect(styleOf(profile("return", "deep-trees")).name).toBe("Pattern Finder");
    expect(styleOf(profile("team", "team")).name).toBe("Team Pick");
    expect(styleOf(profile("rules", "rules")).name).toBe("Checklist");
  });

  it("reads a model without a profile as a Pattern Finder", () => {
    expect(styleOf(undefined).kind).toBe("pattern");
  });

  it("names every style once", () => {
    expect(new Set(STYLES.map((s) => s.name)).size).toBe(STYLES.length);
  });
});
