import { createLogger, newPairs, type HeliusClient, type JupiterClient } from "@trenchscanner/core";
import type { JobRunMeta } from "../scheduler.js";

const logger = createLogger("newpairs");

/**
 * New Pairs (core's newPairs/, moved from HolDEX on 2026-12-07): the Utilities list of tokens that
 * graduated in the last 14 days. Two jobs, always on (user ask 2026-12-07):
 *
 *  - newpairs (every 5 minutes): discovery off the launchpads' marker accounts (free public RPC
 *    first, Helius getTransactionsForAddress when it lags), then Jupiter's market read for new,
 *    due-again and active tokens, then the score and the safety cuts. Prunes hourly.
 *  - newpairs-holders (every 10 minutes): top-holder samples for the shortlist, within the day's
 *    Helius credits.
 */
export interface NewPairsConfig {
  creditCeiling: number;
  detectors: string;
  discoverySource: newPairs.DiscoveryMode;
  rpcUrls: string;
}

const PRUNE_EVERY_MS = 60 * 60_000;

/** Flattens a tally into heartbeat meta: numbers, strings, booleans and nulls only. */
function flat(prefix: string, tally: object): JobRunMeta {
  const out: JobRunMeta = {};
  for (const [k, v] of Object.entries(tally)) {
    if (v === null || ["string", "number", "boolean"].includes(typeof v))
      out[prefix ? `${prefix}${k[0]?.toUpperCase()}${k.slice(1)}` : k] = v as
        string | number | boolean | null;
  }
  return out;
}

export function createNewPairsJobs(
  clients: { helius: HeliusClient | null; jupiter: JupiterClient | null },
  config: NewPairsConfig,
) {
  const settings = () => newPairs.getNewPairSettings(config.creditCeiling);
  const dailyCap = async () => (await settings()).dailyCredits;
  const helius = clients.helius;
  const jupiter = clients.jupiter;

  const discovery = newPairs.createDiscovery({
    freeRpc: newPairs.createFreeRpc({ urls: newPairs.parseFreeRpcUrls(config.rpcUrls) }),
    heliusPage: helius ? (address, opts) => helius.getAddressTransactionsPage(address, opts) : null,
    dailyCap,
    detectors: config.detectors,
    mode: config.discoverySource,
  });
  const market = jupiter
    ? newPairs.createMarket({
        searchTokens: (mints) => jupiter.searchRaw(mints),
        floors: async () => {
          const s = await settings();
          return { minMcap: s.minMcap, minLiquidity: s.minLiquidity };
        },
        blockedNames: () => newPairs.blockedNameSet(config.creditCeiling),
      })
    : null;
  if (!market) logger.warn("New Pairs: no JUPITER_API_KEY, so discovered tokens are never priced or listed");
  const holders = helius
    ? newPairs.createHolderJob({
        reads: {
          mintTokenAccounts: (mint) => helius.getMintTokenAccounts(mint),
          accountOwners: (addresses) => helius.getAccountOwners(addresses),
        },
        dailyCap,
        shortlistSize: async () => (await settings()).shortlistSize,
      })
    : null;

  let lastPruneAt = 0;

  /** Never throws past a step: each step's failure is reported on the heartbeat and the next runs. */
  async function runMain(): Promise<JobRunMeta> {
    const meta: JobRunMeta = {};
    const step = async (name: string, fn: () => Promise<object>) => {
      try {
        Object.assign(meta, flat(name, await fn()));
      } catch (error) {
        meta[`${name}Error`] = String(error instanceof Error ? error.message : error).slice(0, 200);
        logger.warn(`New Pairs ${name} failed`, { error: String(error) });
      }
    };
    await step("discover", async () => {
      const r = await discovery.run({ timeBudgetMs: 120_000 });
      const sum = { detectors: r.detectors.length, found: 0, read: 0, credits: 0, errors: 0, ms: r.ms };
      for (const d of r.detectors) {
        sum.found += d.found;
        sum.read += d.read;
        sum.credits += d.credits;
        if (d.error) sum.errors++;
      }
      return sum;
    });
    if (market) {
      await step("file", () => market.fileNewTokens());
      await step("recheck", () => market.recheck());
      await step("market", () => market.refreshMarket({ deadline: Date.now() + 90_000 }));
      await step("score", () => market.scoreActive());
    }
    if (Date.now() - lastPruneAt >= PRUNE_EVERY_MS) {
      await step("prune", () => newPairs.pruneNewPairs());
      lastPruneAt = Date.now();
    }
    return meta;
  }

  async function runHolders(): Promise<JobRunMeta> {
    if (!holders) return { skipped: "no HELIUS_API_KEY" };
    return flat("", await holders.run({ deadline: Date.now() + 5 * 60_000 }));
  }

  return { runMain, runHolders };
}
