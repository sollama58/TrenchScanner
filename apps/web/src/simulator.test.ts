import { describe, expect, it } from "vitest";
import {
  cleanMoved,
  fmtKnob,
  knobSections,
  KNOB_COPY,
  knobLabel,
  ordinal,
  parseSimHash,
  placeWords,
  shortPlace,
  pctOf,
  settingsQuery,
  simHash,
  simZone,
  smoothPath,
  valueAt,
  type SimKnob,
} from "./simulator";

const linear = Array.from({ length: 101 }, (_, i) => i / 10);
const mostlyZero = Array.from({ length: 101 }, (_, i) => (i < 80 ? 0 : i - 79));
const knob = (k: string, pcts: number[], value: number | null, group: string | null = null): SimKnob => ({
  knob: k,
  label: k,
  unit: "% of supply",
  group,
  filled: 1,
  pcts,
  value,
});

describe("simulator", () => {
  it("colours percentiles red, yellow and green by the owner's bands", () => {
    expect([0, 24, 25, 39, 40, 50, 60, 61, 75, 76, 100].map(simZone)).toEqual([
      "edge",
      "edge",
      "near",
      "near",
      "mid",
      "mid",
      "mid",
      "near",
      "near",
      "edge",
      "edge",
    ]);
  });

  it("maps percentiles to values and back, a shared value sitting at the median when it holds it", () => {
    expect(valueAt(linear, 62)).toBe(6.2);
    expect(valueAt(linear, 140)).toBe(10);
    expect(pctOf(linear, 6.2)).toBe(62);
    expect(pctOf(linear, 6.24)).toBe(62);
    expect(pctOf(mostlyZero, 0)).toBe(50);
    expect(pctOf([...Array(30).fill(0), ...Array.from({ length: 71 }, (_, i) => i + 1)], 0)).toBe(15);
  });

  it("carries the knobs moved as percentiles in the link, and drops what the model lacks", () => {
    const knobs = [knob("simBag_web", linear, 5, "web"), knob("nsXFit", linear, null)];
    expect(simHash({})).toBe("#simulator");
    const h = simHash({ simBag_web: 82, nsXFit: 30 });
    expect(h).toBe("#simulator?k=nsXFit.30,simBag_web.82");
    expect(parseSimHash(h)).toEqual({ nsXFit: 30, simBag_web: 82 });
    expect(parseSimHash("#simulator?k=simBag_web.140,bad-knob.3,x.1.5")).toEqual({});
    // Gone from the model, or where the knob already starts: not a move.
    expect(cleanMoved(knobs, { simBag_web: 50, nsXFit: 30, gone: 3 })).toEqual({ nsXFit: 30 });
    expect(settingsQuery(knobs, { simBag_web: 82, nsXFit: 30 })).toBe("simBag_web:8.2,nsXFit:3");
  });

  it("groups knobs into sections and formats values in their units", () => {
    const sections = knobSections([
      knob("simBag_web", linear, 5, "web"),
      knob("devBuySupplyPct", linear, 5),
      knob("kolFirstBuyers", linear, 0),
      knob("nsXFit", linear, null),
      knob("mystery", linear, 1),
    ]);
    expect(sections.map((s) => s.id)).toEqual(["bags", "launch", "kols", "story", "other"]);
    expect(fmtKnob(12.345, "% of supply")).toBe("12.3%");
    expect(fmtKnob(31_250, "USD")).toBe("$31K");
    expect(fmtKnob(0.625, "0 to 1")).toBe("0.63");
    expect(fmtKnob(null, "wallets")).toBe("unknown");
    expect([1, 2, 3, 4, 11, 12, 13, 21, 62, 100].map(ordinal)).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "11th",
      "12th",
      "13th",
      "21st",
      "62nd",
      "100th",
    ]);
  });

  it("names every knob in plain words with an explanation, and says where a percentile sits", () => {
    // Every knob the model has (core's SIM_KNOBS) has a plain name and a tooltip.
    const knobs = [
      ...[
        "web",
        "webCreatorTied",
        "fastBot",
        "newWallet",
        "regular",
        "thin",
        "launchSniper",
        "quickFlipper",
        "singleShot",
      ].map((g) => `simBag_${g}`),
      "devBuySupplyPct",
      "bundledSupplyPct",
      "top10HolderPct",
      "holderCount",
      "blockZeroHeldPct",
      "linkedCreatorPct",
      "kolTopHolderPct",
      "kolFirstBuyers",
      "kolRecentBuyers",
      "nsReferentConf",
      "nsXFit",
      "nsTrendScore",
      "nsHeatCoins",
      "mcapUsd",
    ];
    for (const k of knobs) {
      expect(KNOB_COPY[k]?.label, k).toBeTruthy();
      expect(KNOB_COPY[k]!.help.length, k).toBeGreaterThan(40);
    }
    expect(knobLabel({ knob: "simBag_web", label: "Webs' bag" })).toBe("Coordinated wallet groups");
    expect(knobLabel({ knob: "unknownKnob", label: "As the API says" })).toBe("As the API says");
    expect([0, 62, 100].map(placeWords)).toEqual([
      "lowest we've seen",
      "higher than 62% of coins",
      "highest we've seen",
    ]);
    expect([0, 12, 50, 82, 100].map(shortPlace)).toEqual([
      "lowest seen",
      "bottom 12%",
      "median",
      "top 18%",
      "highest seen",
    ]);
  });

  it("draws a smooth path through every point", () => {
    const d = smoothPath([
      [0, 0],
      [10, 5],
      [20, 0],
    ]);
    expect(d.startsWith("M0,0")).toBe(true);
    expect(d.match(/C/g)).toHaveLength(2);
    expect(d.endsWith("20,0")).toBe(true);
  });
});
