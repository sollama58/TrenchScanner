import { describe, expect, it } from "vitest";
import { boostedMargin, prng, trainBoostedCurator, type BoostingRow } from "../curation/boosting.js";
import { CANDIDATE_FEATURE_NAMES } from "../curation/features.js";
import { BUYER_GROUPS, type BuyerGroup } from "../wallets/webs.js";
import {
  applySimKnobs,
  auc,
  fitCoinSim,
  SIM_INPUTS,
  SIM_KNOBS,
  SIM_LOOKALIKES,
  SIM_PATH_POINTS,
  SIM_TRAITS,
  simBagInput,
  simBaseline,
  simInputsOf,
  simLabels,
  simLookalikes,
  simMixFromFeatures,
  simPathOf,
  simPeakRank,
  simRead,
  SimRangeError,
  simKnobBounds,
  simKnobPcts,
  type SimMix,
  type SimTrainingRow,
} from "./coinSim.js";

const T0 = Date.parse("2026-11-01T00:00:00Z");

/** Synthetic coins where a big web bag lifts the 2x and a big dev buy lifts the stop. */
function syntheticRows(n: number, seed = 7): SimTrainingRow[] {
  const rand = prng(seed);
  return Array.from({ length: n }, (_, i) => {
    const web = rand() * 30;
    const dev = rand() * 30;
    const bag = Object.fromEntries(BUYER_GROUPS.map((g) => [g, rand() * 5])) as SimMix["bag"];
    bag.web = web;
    const mix: SimMix = {
      bag,
      preBuyers: Math.round(20 + web * 3),
      webBuyers: Math.round(web),
      webCount: 2,
      webMaxWallets: 4,
      devInWeb: 0,
    };
    const win = rand() < 0.05 + web / 40;
    const stop = !win && rand() < 0.2 + dev / 40;
    const peak = win ? 2 + rand() * 3 : 0.5 + rand();
    const path = Array.from(
      { length: SIM_PATH_POINTS },
      (_, k) => 1 + ((peak - 1) * k) / (SIM_PATH_POINTS - 1),
    );
    return {
      tokenId: `t${i}`,
      mint: `m${i}`,
      symbol: null,
      anchorAt: new Date(T0 + i * 60_000),
      inputs: simInputsOf(mix, { devBuySupplyPct: dev, mcapUsd: 15_000 + rand() * 10_000 }),
      win,
      stop,
      win4x: win && peak >= 3,
      // The 10x is not known on every tenth coin (its hour still open).
      win10x: i % 10 === 3 ? null : win && peak >= 3 && web > 18,
      peak: i % 5 === 0 ? null : peak,
      path: i % 5 === 0 ? null : path,
      solIn: BUYER_GROUPS.map((g) => (g === "web" ? web : 1)),
      solOut: BUYER_GROUPS.map(() => 1),
      buyers: BUYER_GROUPS.map((g) => (g === "web" ? Math.round(web * 2) : 3)),
    };
  });
}

describe("coin simulator inputs", () => {
  it("reads only traits the decision rows record", () => {
    const names = new Set<string>(CANDIDATE_FEATURE_NAMES);
    expect(SIM_TRAITS.filter((t) => !names.has(t))).toEqual([]);
    expect(new Set(SIM_INPUTS).size).toBe(SIM_INPUTS.length);
    for (const k of SIM_KNOBS) expect(SIM_INPUTS).toContain(k);
  });

  it("takes the live mix off a decision row only when every bag is there", () => {
    const features: Record<string, unknown> = {
      mixBagLaunchSniperPct: 1,
      mixBagFastBotPct: 2,
      mixBagRegularPct: 3,
      mixBagQuickFlipperPct: 0,
      mixBagSingleShotPct: 0,
      mixBagLatecomerPct: 0,
      mixBagSlowHolderPct: 0,
      mixBagExitLiquidityPct: 0,
      mixBagThinPct: 0,
      mixBagNewWalletPct: 4,
      mixBagWebPct: 10,
      mixBagWebCreatorPct: 2,
      mixPageBuyers: 50,
      mixWebBuyers: 8,
      mixPageComplete: 1,
    };
    const live = simMixFromFeatures(features)!;
    expect(live.complete).toBe(true);
    expect(live.mix.bag.web).toBe(10);
    expect(simInputsOf(live.mix, {}).simWebBag).toBe(12);
    expect(simMixFromFeatures({ ...features, mixBagWebPct: null })).toBeNull();
  });

  it("labels a stop only inside the 15 minutes and never on a win", () => {
    const anchorAt = new Date(T0);
    expect(simLabels({ anchorAt, labelValue: 1, stoppedAt: new Date(T0 + 60_000) })).toEqual({
      win: true,
      stop: false,
      win4x: false,
      win10x: null,
    });
    expect(simLabels({ anchorAt, labelValue: 0, stoppedAt: new Date(T0 + 60_000) })).toEqual({
      win: false,
      stop: true,
      win4x: false,
      win10x: false,
    });
    expect(simLabels({ anchorAt, labelValue: 0, stoppedAt: new Date(T0 + 20 * 60_000) })).toEqual({
      win: false,
      stop: false,
      win4x: false,
      win10x: false,
    });
    // The higher tiers: a clean 4x within 30 minutes off the label, the 10x off the hour's verdict.
    expect(simLabels({ anchorAt, labelValue: 2.3, stoppedAt: null, hit10x: true })).toMatchObject({
      win: true,
      win4x: true,
      win10x: true,
    });
  });

  it("reads the 15-minute path off a recorded price path, and refuses one that ends early", () => {
    const startAt = new Date(T0);
    const rows = [
      { sec: 0, price: 1 },
      { sec: 30, price: 2 },
      { sec: 35, price: 3 },
      { sec: 100, price: 2.5 },
      { sec: 1000, price: 1 },
    ];
    const read = simPathOf(rows, startAt, new Date(T0 + 1_200_000), new Date(T0 + 30_000))!;
    expect(read.path).toHaveLength(SIM_PATH_POINTS);
    expect(read.path[0]).toBe(1);
    expect(read.path[1]).toBe(1.5);
    expect(read.peak).toBe(1.5);
    expect(simPathOf(rows, startAt, new Date(T0 + 600_000), new Date(T0 + 30_000))).toBeNull();
    expect(
      simPathOf(rows, new Date(T0 + 60_000), new Date(T0 + 1_200_000), new Date(T0 + 30_000)),
    ).toBeNull();
  });

  it("scores AUC with ties counted half", () => {
    expect(auc([0.1, 0.4, 0.35, 0.8], [false, false, true, true])).toBeCloseTo(0.75);
    expect(auc([1, 1], [true, false])).toBe(0.5);
    expect(auc([1, 2], [true, true])).toBeNull();
  });
});

describe("the quantile objective", () => {
  it("fits a target's quantiles", async () => {
    const rand = prng(3);
    const rows: BoostingRow[] = Array.from({ length: 2_000 }, (_, i) => {
      const x = rand();
      return {
        anchorAt: new Date(T0 + i * 1_000),
        features: { x },
        labelValue: 0,
        target: x * 10 + rand() * 4,
      };
    });
    const fit = (quantileAlpha: number) =>
      trainBoostedCurator(rows, {
        featureNames: ["x"],
        objective: "quantile",
        quantileAlpha,
        learningRate: 0.1,
        bagSeeds: 1,
      });
    const [q10, q50, q90] = await Promise.all([fit(0.1), fit(0.5), fit(0.9)]);
    // At x = 0.5 the target is 5 plus uniform 0..4: quantiles about 5.4, 7 and 8.6.
    expect(boostedMargin(q10, { x: 0.5 })).toBeGreaterThan(4.6);
    expect(boostedMargin(q10, { x: 0.5 })).toBeLessThan(6.2);
    expect(boostedMargin(q50, { x: 0.5 })).toBeGreaterThan(6.2);
    expect(boostedMargin(q50, { x: 0.5 })).toBeLessThan(7.8);
    expect(boostedMargin(q90, { x: 0.5 })).toBeGreaterThan(7.8);
    expect(boostedMargin(q90, { x: 0.5 })).toBeLessThan(9.4);
  });
});

describe("fitCoinSim", () => {
  it("fits calibrated odds, ranges and a look-alike library, and refuses knobs out of range", async () => {
    const rows = syntheticRows(800);
    const { model, library } = await fitCoinSim(rows, new Date(T0 + 86_400_000));
    expect(library).toHaveLength(800);
    expect(model.oof.aucWin).toBeGreaterThan(0.6);
    expect(model.ranges[simBagInput("web")]!.hi).toBeGreaterThan(25);
    expect(model.buyersPerPct.web).toBeCloseTo(2, 0);

    const coin = rows[400]!;
    const low = applySimKnobs(model, coin.inputs, { [simBagInput("web")]: 1 });
    const high = applySimKnobs(model, coin.inputs, { [simBagInput("web")]: 28 });
    expect(high.simWebBag).toBeCloseTo(28 + (coin.inputs[simBagInput("webCreatorTied")] ?? 0));
    expect(high.simPreBuyers!).toBeGreaterThan(low.simPreBuyers!);
    const readLow = simRead(model, low);
    const readHigh = simRead(model, high);
    expect(readHigh.winPct!).toBeGreaterThan(readLow.winPct!);
    expect(readHigh.peak.p10).toBeLessThanOrEqual(readHigh.peak.p50);
    // The 4x and 10x tiers get their own calibrated heads, and move with the same knob.
    expect(model.tiers?.["4x"]?.rows).toBe(800);
    expect(model.tiers?.["10x"]?.rows).toBe(800 - 80);
    expect(readHigh.tiers["4x"]!).toBeGreaterThan(readLow.tiers["4x"]!);
    expect(readHigh.tiers["10x"]!).toBeGreaterThanOrEqual(readLow.tiers["10x"]!);
    expect(readHigh.tiers["4x"]!).toBeLessThanOrEqual(readHigh.winPct!);
    expect(readHigh.peak.p50).toBeLessThanOrEqual(readHigh.peak.p90);

    expect(() => applySimKnobs(model, coin.inputs, { [simBagInput("web")]: 90 })).toThrow(SimRangeError);
    // The groups' bags together can't pass the whole supply.
    const full = Object.fromEntries(
      ["web", "newWallet", "fastBot", "regular", "launchSniper"].map((g) => [
        simBagInput(g as BuyerGroup),
        25,
      ]),
    );
    expect(() =>
      applySimKnobs(
        {
          ...model,
          ranges: Object.fromEntries(
            Object.entries(model.ranges).map(([k, r]) => [k, { ...r, pcts: undefined, lo: 0, hi: 60 }]),
          ),
        },
        coin.inputs,
        full,
      ),
    ).toThrow(/over 100%/);

    // Each knob reaches from its 0th to its 100th percentile (owner ask 2026-12-05), not only 2nd to 98th.
    const web = model.ranges[simBagInput("web")]!;
    expect(web.pcts).toHaveLength(101);
    expect(web.pcts![0]).toBeLessThanOrEqual(web.lo);
    expect(web.pcts![2]).toBeCloseTo(web.lo, 2);
    expect(web.pcts![50]).toBeCloseTo(web.mid, 2);
    expect(web.pcts![100]).toBeGreaterThanOrEqual(web.hi);
    expect(web.pcts!.every((v, i, a) => i === 0 || v >= a[i - 1]!)).toBe(true);
    expect(() => applySimKnobs(model, coin.inputs, { [simBagInput("web")]: web.pcts![100]! })).not.toThrow();
    expect(() => applySimKnobs(model, coin.inputs, { [simBagInput("web")]: web.pcts![0]! })).not.toThrow();
    expect(simKnobBounds(web)).toEqual({ min: web.pcts![0], max: web.pcts![100] });
    // A model stored before the table existed: straight lines through lo, mid and hi.
    const legacy = simKnobPcts({ lo: 2, mid: 10, hi: 50, filled: 1 });
    expect(legacy).toHaveLength(101);
    expect([legacy[0], legacy[2], legacy[26], legacy[50], legacy[98], legacy[100]]).toEqual([
      2, 2, 6, 10, 50, 50,
    ]);

    // The generic coin: every input at its median, sparse ones unknown, knobs moving it as any coin.
    const generic = simBaseline(model);
    expect(generic[simBagInput("web")]).toBeCloseTo(model.ranges[simBagInput("web")]!.mid, 1);
    expect(generic.devBuySupplyPct).toBeCloseTo(model.ranges.devBuySupplyPct!.mid, 1);
    expect(generic.nsXFit).toBeNull();
    expect(Number.isInteger(generic.simPreBuyers)).toBe(true);
    const genericHigh = simRead(model, applySimKnobs(model, generic, { [simBagInput("web")]: 28 }));
    const genericLow = simRead(model, applySimKnobs(model, generic, { [simBagInput("web")]: 1 }));
    expect(genericHigh.winPct!).toBeGreaterThan(genericLow.winPct!);
    // A model stored before baselines existed falls back to the knobs' range medians.
    const old = simBaseline({ ranges: model.ranges });
    expect(old[simBagInput("web")]).toBe(model.ranges[simBagInput("web")]!.mid);
    expect(old.devHolding).toBeNull();
    expect(() => applySimKnobs(model, coin.inputs, { [simBagInput("slowHolder")]: 1 })).toThrow(/not a knob/);

    const near = simLookalikes(
      library,
      { winRank: readHigh.winRank, stopRank: readHigh.stopRank, peakRank: simPeakRank(model, high) },
      coin.mint,
    );
    expect(near.coins).toBe(SIM_LOOKALIKES);
    expect(near.paths.every((p) => p.mint !== coin.mint)).toBe(true);
    expect(near.band).toHaveLength(SIM_PATH_POINTS);
    expect(near.band[0]!.p50).toBe(1);
    expect(near.tierShare["4x"]).toBeGreaterThan(0);
    expect(near.tierShare["4x"]!).toBeLessThanOrEqual(near.winShare);
    expect(near.band.every((b) => b.p10 <= b.p25 && b.p25 <= b.p50 && b.p50 <= b.p75 && b.p75 <= b.p90)).toBe(
      true,
    );
    expect(near.traded.map((t) => t.group)).toEqual([...BUYER_GROUPS]);
    // The look-alikes of a high-odds reading won more than those of a low one.
    const nearLow = simLookalikes(library, {
      winRank: readLow.winRank,
      stopRank: readLow.stopRank,
      peakRank: simPeakRank(model, low),
    });
    expect(near.winShare).toBeGreaterThan(nearLow.winShare);
  }, 120_000);

  it("refuses too few rows", async () => {
    await expect(fitCoinSim(syntheticRows(50))).rejects.toThrow(/too few rows/);
  });
});
