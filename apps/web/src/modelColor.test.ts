import { describe, expect, it } from "vitest";
import { modelColor, modelHue } from "./modelColor";

describe("modelColor", () => {
  it("gives a model the same colour every time, ignoring case and spacing", () => {
    expect(modelColor("Trader")).toBe(modelColor(" trader "));
    expect(modelColor("Moonshot")).toMatch(/^hsl\(\d+ 85% 68%\)$/);
  });

  it("never lands on the brand orange, the win green or the loss red", () => {
    const names = [
      "Trader",
      "Moonshot",
      "Sharp",
      "Momentum",
      "Order Flow",
      "Safe",
      "Consensus",
      "Trees",
      "Gems",
    ];
    for (const n of names) {
      const h = modelHue(n);
      expect((h >= 44 && h < 88) || (h >= 165 && h < 340)).toBe(true);
    }
  });

  it("spreads a handful of model names over different hues", () => {
    const names = ["Trader", "Moonshot", "Sharp", "Momentum", "Order Flow", "Safe", "Consensus"];
    expect(new Set(names.map(modelHue)).size).toBe(names.length);
  });

  it("falls back to the muted ink without a name", () => {
    expect(modelColor(null)).toBe("var(--muted)");
    expect(modelColor(" ")).toBe("var(--muted)");
  });
});
