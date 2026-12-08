import { describe, expect, it } from "vitest";
import { STYLES } from "../modelStyle";
import { botLayers, GRID_H, GRID_W, outlineOf, shadingOf } from "./botSprites";

describe("botLayers", () => {
  it("draws every style inside the grid, with at least one layer that moves", () => {
    for (const style of STYLES) {
      const layers = botLayers(style.kind, 200);
      expect(layers.length, style.kind).toBeGreaterThan(0);
      expect(
        layers.some((l) => l.motion !== ""),
        style.kind,
      ).toBe(true);
      for (const l of layers) {
        for (const p of l.paints) {
          for (const [, x, y] of p.d.matchAll(/M(-?\d+) (-?\d+)/g)) {
            expect(Number(x), style.kind).toBeGreaterThanOrEqual(-1);
            expect(Number(x), style.kind).toBeLessThanOrEqual(GRID_W);
            expect(Number(y), style.kind).toBeGreaterThanOrEqual(-1);
            expect(Number(y), style.kind).toBeLessThanOrEqual(GRID_H);
          }
        }
      }
    }
  });

  it("gives each colour of a layer one path, and caches a style and hue", () => {
    const a = botLayers("sniper", 200);
    expect(botLayers("sniper", 200)).toBe(a);
    for (const l of a) expect(new Set(l.paints.map((p) => p.fill)).size).toBe(l.paints.length);
  });
});

describe("outlineOf and shadingOf", () => {
  it("rings a pixel with four outline pixels, and lights its open top-left edge", () => {
    const one = [[5, 5, "H"]] as const;
    expect(
      outlineOf(one)
        .map(([x, y]) => `${x},${y}`)
        .sort(),
    ).toEqual(["4,5", "5,4", "5,6", "6,5"]);
    expect(shadingOf(one)).toEqual([[5, 5, "hi"]]);
  });

  it("shades a bottom-right edge dark and leaves the visor flat", () => {
    const block = [
      [0, 0, "H"],
      [1, 0, "H"],
      [0, 1, "H"],
      [1, 1, "H"],
      [2, 2, "v"],
    ] as const;
    expect(shadingOf(block)).toEqual([
      [0, 0, "hi"],
      [1, 0, "hi"],
      [0, 1, "hi"],
      [1, 1, "lo"],
    ]);
  });
});
