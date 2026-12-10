import { describe, expect, it } from "vitest";
import { FDSA_DEFAULT_EXIT_PLAN, learnedNetPlan } from "@trenchscanner/core";
import { pricingSeller } from "./alertExitPricing.js";
import { exitSellerOf } from "./exitModelSeller.js";

const learner = { trees: [], baseScore: 0, featureNames: [] };

describe("exitSellerOf", () => {
  it("reads a run from before 2026-12-10 as the sell-everything trader on the tuned plan", () => {
    const s = exitSellerOf({
      plan: FDSA_DEFAULT_EXIT_PLAN,
      learner,
      learnerCut: 0.7,
      exam: { learned: {} },
    })!;
    expect(s.learned).toMatchObject({ cut: 0.7, fullCut: 0.7, net: "tuned", plan: FDSA_DEFAULT_EXIT_PLAN });
  });

  it("reads the scale-out trader's full cut and wider net", () => {
    const net = learnedNetPlan(FDSA_DEFAULT_EXIT_PLAN);
    const s = exitSellerOf({
      plan: FDSA_DEFAULT_EXIT_PLAN,
      learner,
      learnerCut: 0.6,
      exam: { learned: { cut: 0.6, fullCut: 0.8, net: "wide", plan: net } },
    })!;
    expect(s.plan).toEqual(FDSA_DEFAULT_EXIT_PLAN);
    expect(s.learned).toMatchObject({ cut: 0.6, fullCut: 0.8, net: "wide", plan: net });
  });

  it("leaves out a trader whose net doesn't read, and one with no cut", () => {
    const bad = exitSellerOf({
      plan: FDSA_DEFAULT_EXIT_PLAN,
      learner,
      learnerCut: 0.6,
      exam: { learned: { fullCut: 0.8, plan: { nonsense: true } } },
    })!;
    expect(bad.learned).toBeNull();
    expect(exitSellerOf({ plan: FDSA_DEFAULT_EXIT_PLAN, learner, learnerCut: null })!.learned).toBeNull();
  });
});

describe("pricingSeller", () => {
  it("prices Profit on the tuned rule alone (user pick 2026-12-10)", () => {
    const s = exitSellerOf({ plan: FDSA_DEFAULT_EXIT_PLAN, learner, learnerCut: 0.7 })!;
    expect(s.learned).not.toBeNull();
    expect(pricingSeller(s)).toEqual({ plan: FDSA_DEFAULT_EXIT_PLAN, learned: null });
  });
});
