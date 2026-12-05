import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  applySimKnobs,
  BUYER_GROUPS,
  latestCoinSimId,
  loadCoinSim,
  prisma,
  SIM_BAG_KNOB_GROUPS,
  SIM_GROUP_LABELS,
  SIM_KNOB_LABELS,
  SIM_KNOBS,
  SIM_TRAITS_SQL,
  simBagInput,
  simInputsOf,
  simLabels,
  simLookalikes,
  simMixFromFeatures,
  simPeakRank,
  simBaseline,
  simRead,
  SimRangeError,
  simTapeMixes,
  type CoinSimParams,
  type SimLibraryCoin,
  type SimMix,
} from "@trenchscanner/core";

/**
 * Admin > Coin simulator (owner pick "Admin-only preview first", 2026-12-05; core's
 * sim/coinSim.ts): change a coin's knobs and read the calibrated odds of a 2x before the stop and
 * of the stop first, the model's 15-minute peak band, and what the 150 most similar earlier coins
 * really did and who traded them. Behind the admin login only; nothing here is shown to users.
 * Reads only: the model the trainer's coinSimJob.ts stored, and the coin's own rows.
 *
 * The coin's buyer mix comes from the live mix recorded at its decision when that page was the
 * coin's whole history (then it is what the tape reads), else from its stored tape, else from the
 * live page as it was (marked: its bags are the newest trades', not the coin's since launch).
 */

const mintRe = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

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

/** The generic coin: knob settings only. */
export const genericSimQuerySchema = z.object({ set: settingsSchema });

/** A real coin: its mint and knob settings. */
export const coinSimQuerySchema = z.object({
  mint: z.string().regex(mintRe, "not a valid mint"),
  set: settingsSchema,
});

/** The newest stored model, kept while it stays the newest. */
type Stored = { id: string; model: CoinSimParams; library: SimLibraryCoin[] } | null;
let cached: Stored = null;
let loading: Promise<Stored> | null = null;

async function currentModel(): Promise<Stored> {
  const latest = await latestCoinSimId();
  if (!latest) return null;
  if (cached?.id === latest.id) return cached;
  loading ??= loadCoinSim(latest.id)
    .then((m) => (cached = m))
    .finally(() => (loading = null));
  return loading;
}

/** Test hook. */
export function resetCoinSimCache(): void {
  cached = null;
  loading = null;
}

type MixSource = "live" | "tape" | "tape-partial" | "live-page";

const knobList = (model: CoinSimParams) =>
  SIM_KNOBS.filter((k) => model.ranges[k]).map((k) => ({
    knob: k,
    label: SIM_KNOB_LABELS[k]?.label ?? k,
    unit: SIM_KNOB_LABELS[k]?.unit ?? "",
    group: SIM_BAG_KNOB_GROUPS.find((g) => simBagInput(g) === k) ?? null,
    ...model.ranges[k]!,
  }));

export async function registerAdminCoinSimRoutes(app: FastifyInstance) {
  // The stored model: when it was fitted, on what, how well it separates, and every knob's range.
  app.get("/coin-sim", async () => {
    const m = await currentModel();
    if (!m) return { model: null };
    const { model } = m;
    return {
      model: {
        id: m.id,
        trainedAt: model.trainedAt,
        rows: model.rows,
        windowFrom: model.windowFrom,
        windowTo: model.windowTo,
        baseWinPct: Math.round(model.baseWin * 1000) / 10,
        baseStopPct: Math.round(model.baseStop * 1000) / 10,
        oof: model.oof,
        withPath: m.library.filter((c) => c.path !== null).length,
      },
      knobs: knobList(model),
      groups: BUYER_GROUPS.map((g) => ({ group: g, label: SIM_GROUP_LABELS[g] })),
    };
  });

  // The generic coin (owner ask 2026-12-05): every input at the training coins' median, with the
  // knobs set. "As it was" is the generic coin untouched.
  app.get("/coin-sim/generic", async (request, reply) => {
    const parsed = genericSimQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    }
    const m = await currentModel();
    if (!m)
      return reply.code(503).send({ error: "no coin simulator model yet: the trainer fits one hourly" });
    const { model, library } = m;
    const base = simBaseline(model);
    let knobbed;
    try {
      knobbed = applySimKnobs(model, base, parsed.data.set);
    } catch (err) {
      if (err instanceof SimRangeError)
        return reply.code(400).send({ error: err.message, knob: err.knob, range: err.range ?? null });
      throw err;
    }
    const asIs = simRead(model, base);
    const withKnobs = simRead(model, knobbed);
    const near = (reading: typeof asIs, x: typeof base) =>
      simLookalikes(library, {
        winRank: reading.winRank,
        stopRank: reading.stopRank,
        peakRank: simPeakRank(model, x),
      });
    const nearAsIs = near(asIs, base);
    return {
      modelId: m.id,
      trainedAt: model.trainedAt,
      settings: parsed.data.set,
      knobs: knobList(model).map((k) => ({ ...k, value: base[k.knob] ?? null })),
      bags: BUYER_GROUPS.map((g) => ({ group: g, pct: knobbed[simBagInput(g)] ?? 0 })),
      preBuyers: knobbed.simPreBuyers ?? null,
      asIs: {
        ...asIs,
        lookalikes: {
          winShare: nearAsIs.winShare,
          stopShare: nearAsIs.stopShare,
          withPath: nearAsIs.withPath,
          band: nearAsIs.band,
          peak: nearAsIs.peak,
        },
      },
      withKnobs: { ...withKnobs, lookalikes: near(withKnobs, knobbed) },
    };
  });

  // One coin, as it was and with the knobs set.
  app.get("/coin-sim/coin", async (request, reply) => {
    const parsed = coinSimQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    }
    const m = await currentModel();
    if (!m)
      return reply.code(503).send({ error: "no coin simulator model yet: the trainer fits one hourly" });
    const { model, library } = m;
    const token = await prisma.token.findUnique({
      where: { mintAddress: parsed.data.mint },
      select: { id: true, mintAddress: true, symbol: true, name: true },
    });
    if (!token) return reply.code(404).send({ error: "no such coin" });

    // The decision: the one its tape was read against, else its newest decision moment.
    const decision = (
      await prisma.$queryRaw<
        {
          id: string;
          anchorAt: Date;
          labelValue: number | null;
          stoppedAt: Date | null;
          traits: Record<string, unknown>;
          mix: Record<string, unknown>;
        }[]
      >`
        SELECT o."id", o."anchorAt", o."labelValue", o."stoppedAt", ${SIM_TRAITS_SQL} AS traits,
               jsonb_strip_nulls(jsonb_build_object(
                 'mixBagLaunchSniperPct', o."features"->'mixBagLaunchSniperPct',
                 'mixBagFastBotPct', o."features"->'mixBagFastBotPct',
                 'mixBagRegularPct', o."features"->'mixBagRegularPct',
                 'mixBagQuickFlipperPct', o."features"->'mixBagQuickFlipperPct',
                 'mixBagSingleShotPct', o."features"->'mixBagSingleShotPct',
                 'mixBagLatecomerPct', o."features"->'mixBagLatecomerPct',
                 'mixBagSlowHolderPct', o."features"->'mixBagSlowHolderPct',
                 'mixBagExitLiquidityPct', o."features"->'mixBagExitLiquidityPct',
                 'mixBagThinPct', o."features"->'mixBagThinPct',
                 'mixBagNewWalletPct', o."features"->'mixBagNewWalletPct',
                 'mixBagWebPct', o."features"->'mixBagWebPct',
                 'mixBagWebCreatorPct', o."features"->'mixBagWebCreatorPct',
                 'mixPageBuyers', o."features"->'mixPageBuyers',
                 'mixWebBuyers', o."features"->'mixWebBuyers',
                 'mixWebCount', o."features"->'mixWebCount',
                 'mixWebMaxWallets', o."features"->'mixWebMaxWallets',
                 'mixDevInWeb', o."features"->'mixDevInWeb',
                 'mixPageComplete', o."features"->'mixPageComplete'
               )) AS mix
        FROM "CandidateOutcome" o
        LEFT JOIN "TokenTradeTape" t ON t."outcomeId" = o."id"
        WHERE o."tokenId" = ${token.id} AND o."sampleKind" IN ('event', 'entry', 'second', 'emission', 'hourly')
        ORDER BY (t."tokenId" IS NOT NULL) DESC, o."anchorAt" DESC
        LIMIT 1`
    )[0];
    if (!decision) return reply.code(404).send({ error: "the coin has no decision row" });

    const live = simMixFromFeatures(decision.mix);
    const tape = (await simTapeMixes([token.id])).get(token.id);
    let mix: SimMix;
    let source: MixSource;
    if (live?.complete) {
      mix = live.mix;
      source = "live";
    } else if (tape) {
      mix = tape.mix;
      source = tape.status === "done" ? "tape" : "tape-partial";
    } else if (live) {
      mix = live.mix;
      source = "live-page";
    } else {
      return reply.code(404).send({
        error:
          "no buyer mix for this coin: no live mix was recorded at its decision and it has no stored tape",
      });
    }

    const inputs = simInputsOf(mix, decision.traits);
    let knobbed;
    try {
      knobbed = applySimKnobs(model, inputs, parsed.data.set);
    } catch (err) {
      if (err instanceof SimRangeError)
        return reply.code(400).send({ error: err.message, knob: err.knob, range: err.range ?? null });
      throw err;
    }
    const asIs = simRead(model, inputs);
    const withKnobs = simRead(model, knobbed);
    const near = (reading: typeof asIs, x: typeof inputs) =>
      simLookalikes(
        library,
        { winRank: reading.winRank, stopRank: reading.stopRank, peakRank: simPeakRank(model, x) },
        token.mintAddress,
      );
    const nearAsIs = near(asIs, inputs);
    const nearKnobs = near(withKnobs, knobbed);
    const own = library.find((c) => c.mint === token.mintAddress);
    const labels =
      decision.labelValue === null
        ? null
        : simLabels({
            anchorAt: decision.anchorAt,
            labelValue: decision.labelValue,
            stoppedAt: decision.stoppedAt,
          });

    return {
      modelId: m.id,
      trainedAt: model.trainedAt,
      coin: {
        mint: token.mintAddress,
        symbol: token.symbol,
        name: token.name,
        decisionAt: decision.anchorAt.toISOString(),
        mixSource: source,
        // In the model's training rows (its own reads there are out of fold), so not a fresh coin.
        inLibrary: own !== undefined,
        outcome: labels ? { ...labels, peak: own?.peak ?? null, path: own?.path ?? null } : null,
        bags: BUYER_GROUPS.map((g) => ({ group: g, pct: mix.bag[g] })),
        preBuyers: mix.preBuyers,
        webBuyers: mix.webBuyers,
        webCount: mix.webCount,
        devInWeb: mix.devInWeb,
      },
      settings: parsed.data.set,
      knobs: knobList(model).map((k) => ({ ...k, value: inputs[k.knob] ?? null })),
      asIs: {
        ...asIs,
        lookalikes: {
          winShare: nearAsIs.winShare,
          stopShare: nearAsIs.stopShare,
          withPath: nearAsIs.withPath,
          band: nearAsIs.band,
          peak: nearAsIs.peak,
        },
      },
      withKnobs: { ...withKnobs, lookalikes: nearKnobs },
    };
  });
}
