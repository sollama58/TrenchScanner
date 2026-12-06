import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  applySimKnobs,
  BUYER_GROUPS,
  latestCoinSimId,
  loadCoinSim,
  SIM_BAG_KNOB_GROUPS,
  SIM_GROUP_LABELS,
  SIM_KNOB_LABELS,
  SIM_KNOBS,
  SIM_MAX_SUPPLY_PCT,
  SIM_TIERS,
  simBagInput,
  simBaseline,
  simKnobPcts,
  simLookalikes,
  simPeakRank,
  simRead,
  SimRangeError,
  type CoinSimParams,
  type SimInputs,
  type SimLibraryCoin,
  type SimLookalikes,
} from "@trenchscanner/core";

/**
 * The #simulator page (owner ask 2026-12-05: "the simulator tab is interesting, let's make it have
 * its own page, accessible for users via the Utility page"; core's sim/coinSim.ts says what the
 * model is). A generic coin, every factor at the median of the coins the model was fitted on, whose
 * knobs the reader moves anywhere from the 0th to the 100th percentile of those coins, and reads
 * the calibrated odds of a 2x within 15 minutes before the -50% stop, of the stop first, the
 * model's 15-minute peak band, and what the 150 most similar earlier coins really did.
 *
 * Behind authenticateSubscriber like every other tab. Reads only the model the trainer's
 * coinSimJob.ts stored. A reader sees no model internals (no ids, no out-of-fold scores, no other
 * coin's mint): the knobs, the readings and the look-alikes' band. It reads a generic coin only:
 * the admin preview's "start from a real coin" was dropped with the move (same ask).
 */

/** `set=knob:value,knob:value`, at most one value per knob. */
const settingsSchema = z
  .string()
  .max(2_000)
  .optional()
  .transform((v, ctx) => {
    const out: Record<string, number> = {};
    for (const part of (v ?? "").split(",").filter(Boolean)) {
      const [knob, raw, extra] = part.split(":");
      const value = Number(raw);
      if (!knob || raw === undefined || raw === "" || extra !== undefined || !Number.isFinite(value)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `bad setting "${part}" (knob:value)` });
        return z.NEVER;
      }
      if (!SIM_KNOBS.includes(knob)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${knob} is not a knob` });
        return z.NEVER;
      }
      out[knob] = value;
    }
    return out;
  });

/** The generic coin's knob settings. */
export const coinSimQuerySchema = z.object({ set: settingsSchema });

/** The newest stored model, kept while it stays the newest, with its untouched generic reading. */
type Stored = {
  id: string;
  model: CoinSimParams;
  library: SimLibraryCoin[];
  base: SimInputs;
  untouched: { reading: ReturnType<typeof simRead>; near: SimLookalikes };
} | null;
let cached: Stored = null;
let loading: Promise<Stored> | null = null;

async function currentModel(): Promise<Stored> {
  const latest = await latestCoinSimId();
  if (!latest) return null;
  if (cached?.id === latest.id) return cached;
  loading ??= loadCoinSim(latest.id)
    .then((m) => {
      if (!m) return null;
      const base = genericBase(m.model);
      const reading = simRead(m.model, base);
      const near = lookalikes(m.model, m.library, reading, base);
      cached = { ...m, base, untouched: { reading, near } };
      return cached;
    })
    .finally(() => (loading = null));
  return loading;
}

/**
 * The generic coin: every input at the training coins' median, except the market cap, which starts
 * at the lowest one read (owner ask 2026-12-06: "start at a lower mcap, closer to where we first
 * detect tokens"). The scanner reads nothing under MCAP_FILTER_MIN ($7K), so that floor is as low
 * as the data goes.
 */
export function genericBase(model: CoinSimParams): SimInputs {
  const base = simBaseline(model);
  const range = model.ranges.mcapUsd;
  const floor = range ? simKnobPcts(range)[0] : undefined;
  return typeof floor === "number" && Number.isFinite(floor) && floor > 0
    ? { ...base, mcapUsd: floor }
    : base;
}

/** Test hook. */
export function resetCoinSimCache(): void {
  cached = null;
  loading = null;
}

const lookalikes = (
  model: CoinSimParams,
  library: SimLibraryCoin[],
  reading: ReturnType<typeof simRead>,
  inputs: SimInputs,
) =>
  simLookalikes(library, {
    winRank: reading.winRank,
    stopRank: reading.stopRank,
    peakRank: simPeakRank(model, inputs),
  });

/** What a reader gets of the look-alikes: shares, the band and who traded, never their mints. */
const lookalikeView = (near: SimLookalikes) => ({
  coins: near.coins,
  winShare: near.winShare,
  stopShare: near.stopShare,
  tierShare: near.tierShare,
  withPath: near.withPath,
  band: near.band,
  peak: near.peak,
  traded: near.traded,
});

/** Every knob, its value at each whole percentile of the training coins, and the generic coin's value. */
const knobList = (model: CoinSimParams, base: SimInputs) =>
  SIM_KNOBS.filter((k) => model.ranges[k]).map((k) => ({
    knob: k,
    label: SIM_KNOB_LABELS[k]?.label ?? k,
    unit: SIM_KNOB_LABELS[k]?.unit ?? "",
    group: SIM_BAG_KNOB_GROUPS.find((g) => simBagInput(g) === k) ?? null,
    filled: model.ranges[k]!.filled,
    // Never below 0, and a share of supply never past 100% (user ask 2026-12-06).
    pcts: simKnobPcts(model.ranges[k]!).map((v) =>
      Math.max(0, SIM_KNOB_LABELS[k]?.unit === "% of supply" ? Math.min(SIM_MAX_SUPPLY_PCT, v) : v),
    ),
    value: base[k] ?? null,
  }));

export async function registerCoinSimRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticateSubscriber);

  // The stored model in a reader's terms: when it was fitted, on how many coins, the base rates,
  // and every knob with its percentile table.
  app.get("/", async () => {
    const m = await currentModel();
    if (!m) return { model: null };
    const { model } = m;
    return {
      model: {
        trainedAt: model.trainedAt,
        rows: model.rows,
        windowFrom: model.windowFrom,
        windowTo: model.windowTo,
        baseWinPct: Math.round(model.baseWin * 1000) / 10,
        baseStopPct: Math.round(model.baseStop * 1000) / 10,
        // The 4x and 10x tiers' base rates (null until a fit has their heads).
        baseTierPct: Object.fromEntries(
          SIM_TIERS.map((t) => {
            const h = model.tiers?.[t];
            return [t, h ? Math.round(h.base * 1000) / 10 : null];
          }),
        ),
        withPath: m.library.filter((c) => c.path !== null).length,
      },
      knobs: knobList(model, m.base),
      // The bags of the groups that aren't knobs (they stay at the typical coin's), which the
      // knobs' bags must leave room for: all the groups together hold at most the whole supply.
      fixedBagPct:
        Math.round(
          BUYER_GROUPS.filter((g) => !SIM_BAG_KNOB_GROUPS.includes(g)).reduce(
            (s, g) => s + Math.max(0, m.base[simBagInput(g)] ?? 0),
            0,
          ) * 10_000,
        ) / 10_000,
      maxSupplyPct: SIM_MAX_SUPPLY_PCT,
      groups: BUYER_GROUPS.map((g) => ({ group: g, label: SIM_GROUP_LABELS[g] })),
    };
  });

  // The generic coin with the knobs set. "Untouched" is the generic coin as it starts.
  app.get("/generic", async (request, reply) => {
    const parsed = coinSimQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    }
    const m = await currentModel();
    if (!m)
      return reply.code(503).send({ error: "no coin simulator model yet: the trainer fits one hourly" });
    const { model, library, base, untouched } = m;
    let knobbed;
    try {
      knobbed = applySimKnobs(model, base, parsed.data.set);
    } catch (err) {
      if (err instanceof SimRangeError) return reply.code(400).send({ error: err.message, knob: err.knob });
      throw err;
    }
    const withKnobs = Object.keys(parsed.data.set).length > 0 ? simRead(model, knobbed) : untouched.reading;
    const near =
      Object.keys(parsed.data.set).length > 0
        ? lookalikes(model, library, withKnobs, knobbed)
        : untouched.near;
    return {
      trainedAt: model.trainedAt,
      settings: parsed.data.set,
      bags: BUYER_GROUPS.map((g) => ({ group: g, pct: knobbed[simBagInput(g)] ?? 0 })),
      preBuyers: knobbed.simPreBuyers ?? null,
      untouched: {
        winPct: untouched.reading.winPct,
        stopPct: untouched.reading.stopPct,
        tiers: untouched.reading.tiers,
        peak: untouched.reading.peak,
        lookalikes: {
          winShare: untouched.near.winShare,
          stopShare: untouched.near.stopShare,
          band: untouched.near.band,
        },
      },
      withKnobs: {
        winPct: withKnobs.winPct,
        stopPct: withKnobs.stopPct,
        tiers: withKnobs.tiers,
        peak: withKnobs.peak,
        lookalikes: lookalikeView(near),
      },
    };
  });
}
