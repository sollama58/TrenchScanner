import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TrenchScene } from "./TrenchScene";
import { buildScene, label, LOOP, OUTCOMES, PATTERN, PICKER_X } from "./conveyorScene";

describe("the home page's conveyor scene", () => {
  it("rejects more coins than it picks, and every picker gets a turn", () => {
    const rugs = [...PATTERN].filter((c) => c === "R").length;
    const picks = PATTERN.length - rugs;
    expect(rugs).toBeGreaterThan(PATTERN.length / 2);
    expect(picks).toBeGreaterThanOrEqual(PICKER_X.length * 3);
    // One coin every 0.8 s fills the loop exactly, so the chute never pauses at the seam.
    expect(PATTERN.length * 0.8).toBeCloseTo(LOOP);
  });

  it("rotates through three halfway stalls and wins from 2x to 10x", () => {
    for (const k of ["H1", "H2", "H3", "M"]) expect(OUTCOMES).toContain(k);
    const wins = OUTCOMES.filter((o) => /^[WF]\d+$/.test(o)).map((o) => Number(o.slice(1)));
    expect(Math.min(...wins)).toBe(2);
    expect(Math.max(...wins)).toBeLessThanOrEqual(10);
    expect(new Set(wins).size).toBeGreaterThanOrEqual(5);
  });

  it("draws multipliers in its pixel font", () => {
    expect(label("2X")).toEqual(["ggg.g.g", "..g.g.g", "ggg..g.", "g...g.g", "ggg.g.g"]);
    expect(label("10X")[0]).toHaveLength(11);
  });

  it("builds one keyframe set per moving part, and renders", () => {
    const scene = buildScene();
    expect(buildScene()).toBe(scene);
    expect(scene.pickerHops).toHaveLength(PICKER_X.length);
    // Every class the markup uses has its rule.
    const used = new Set(
      [...`${scene.back}${scene.mid}${scene.coins}`.matchAll(/class="([^"]+)"/g)].map((m) => m[1]),
    );
    for (const cls of used) expect(scene.css).toContain(`.${cls}{`);
    const html = renderToStaticMarkup(<TrenchScene />);
    expect(html).toContain("Dud to 10x");
    expect(html.match(/class="pbot"/g)).toHaveLength(PICKER_X.length + 1);
  });
});
