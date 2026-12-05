// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, describe, expect, it } from "vitest";
import {
  latestCoinSimId,
  loadCoinSim,
  prisma,
  simBagInput,
  SIM_PATH_POINTS,
  simTapeMixes,
} from "@trenchscanner/core";
import { runCoinSimJob } from "./coinSimJob.js";
import { packPath } from "./pricePathRecorder.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `coin-sim-test-${Date.now()}`;
// Far from every other suite's rows, so the job's 30-day window holds only these coins.
const NOW = new Date("2027-03-01T00:00:00Z");
const COINS = 320;

describe.skipIf(!dbAvailable)("coin simulator job", () => {
  afterAll(async () => {
    if (!dbAvailable) return;
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
    await prisma.walletWeb.deleteMany({ where: { wallet: { startsWith: TAG } } });
    await prisma.walletBehaviour.deleteMany({ where: { wallet: { startsWith: TAG } } });
    await prisma.pricePathRecord.deleteMany({ where: { mint: { startsWith: TAG } } });
    await prisma.coinSimModel.deleteMany({});
  });

  it("reads each coin's mix off its tape against the web book, fits the model and stores it with its library", async () => {
    const w = (name: string) => `${TAG}-${name}`;
    await prisma.walletWeb.createMany({
      data: [
        {
          wallet: w("web1"),
          webId: w("web1"),
          size: 2,
          creatorTied: false,
          leader: null,
          coins: 9,
          computedAt: NOW,
        },
        {
          wallet: w("web2"),
          webId: w("web1"),
          size: 2,
          creatorTied: false,
          leader: null,
          coins: 9,
          computedAt: NOW,
        },
      ],
    });
    await prisma.walletBehaviour.create({
      data: { wallet: w("bot"), type: "fastBot", coins: 30, computedAt: NOW },
    });

    // Coins where the web holds more win more often (every third coin with a web bag over 10%).
    await prisma.token.createMany({
      data: Array.from({ length: COINS }, (_, i) => ({ mintAddress: `${TAG}-${i}`, symbol: `S${i}` })),
    });
    const tokens = await prisma.token.findMany({
      where: { mintAddress: { startsWith: TAG } },
      select: { id: true, mintAddress: true },
    });
    const byIndex = new Map(tokens.map((t) => [Number(t.mintAddress.slice(TAG.length + 1)), t.id]));
    for (let i = 0; i < COINS; i++) {
      const tokenId = byIndex.get(i)!;
      const anchorAt = new Date(NOW.getTime() - (COINS - i) * 3_600_000);
      const webPct = (i * 7) % 20;
      const win = webPct > 10 && i % 3 === 0;
      const stop = !win && i % 4 === 0;
      const o = await prisma.candidateOutcome.create({
        data: {
          tokenId,
          anchorAt,
          anchorPriceUsd: 1,
          anchorMcapUsd: 20_000,
          features: { devBuySupplyPct: i % 13, mcapUsd: 20_000, top10HolderPct: 20 },
          sampleKind: "event",
          nextCheckAt: anchorAt,
          peak1hPriceUsd: 1,
          low1hPriceUsd: 1,
          lowBefore2xPriceUsd: 1,
          peak24hPriceUsd: 1,
          finalizedAt: new Date(anchorAt.getTime() + 1_800_000),
          labelValue: win ? 1 : 0,
          stoppedAt: stop ? new Date(anchorAt.getTime() + 300_000) : null,
        },
      });
      await prisma.tokenTradeTape.create({
        data: {
          tokenId,
          outcomeId: o.id,
          anchorAt,
          reason: "called",
          status: "done",
          windowEnd: new Date(anchorAt.getTime() + 1_800_000),
          creator: w("web1"),
        },
      });
      const before = new Date(anchorAt.getTime() - 30_000);
      const activity = (wallet: string, held: number, solIn: number) => ({
        tokenId,
        wallet,
        buys: 1,
        sells: 0,
        solIn,
        tokensBought: held * 1e7,
        firstBuyAt: before,
        heldPctAtAnchor: held,
      });
      await prisma.tokenWalletActivity.createMany({
        data: [
          activity(w("web1"), webPct / 2, 1),
          activity(w("web2"), webPct / 2, 1),
          activity(w("bot"), 5, 0.5),
          activity(w(`new${i}`), 3, 0.2),
        ],
      });
      if (i % 2 === 0) {
        const peak = win ? 2.4 : 1.2;
        const seconds = Array.from({ length: 40 }, (_, k) => ({
          sec: k * 30,
          price: k === 0 ? 1 : k === 10 ? peak : 1.1,
          netSol: 0,
          changes: 1,
        }));
        const data = packPath(seconds);
        await prisma.pricePathRecord.create({
          data: {
            mint: `${TAG}-${i}`,
            startAt: new Date(anchorAt.getTime() - 60_000),
            endAt: new Date(anchorAt.getTime() - 60_000 + 1_200_000),
            seconds: 40,
            bytes: data.length,
            reason: "aged",
            data,
          },
        });
      }
    }

    // One coin's mix, read as both the job and the API read it.
    const mixes = await simTapeMixes([byIndex.get(3)!]);
    const mix = mixes.get(byIndex.get(3)!)!;
    expect(mix.status).toBe("done");
    expect(mix.mix.bag.web).toBeCloseTo(((3 * 7) % 20) / 1, 3);
    expect(mix.mix.bag.fastBot).toBe(5);
    expect(mix.mix.bag.newWallet).toBe(3);
    expect(mix.mix.preBuyers).toBe(4);
    expect(mix.mix.webBuyers).toBe(2);
    expect(mix.mix.webCount).toBe(1);
    expect(mix.mix.webMaxWallets).toBe(2);
    expect(mix.mix.devInWeb).toBe(1);

    const meta = await runCoinSimJob({ now: () => NOW.getTime() });
    expect(meta.coins).toBe(COINS);
    expect(meta.withPath).toBe(COINS / 2);
    const latest = await latestCoinSimId();
    expect(latest?.id).toBe(meta.modelId);
    const stored = await loadCoinSim(latest!.id);
    expect(stored!.library).toHaveLength(COINS);
    expect(stored!.model.ranges[simBagInput("web")]!.hi).toBeGreaterThan(15);
    const withPath = stored!.library.find((c) => c.path !== null)!;
    expect(withPath.path).toHaveLength(SIM_PATH_POINTS);
    // The path is read from the decision (60 s into the record, price 1.1): its peak is 1.2 or 2.4 over that.
    expect(withPath.path![0]).toBe(1);
    expect([1.091, 2.182]).toContain(withPath.peak);

    // The store keeps the newest few.
    for (let k = 0; k < 3; k++) await runCoinSimJob({ now: () => NOW.getTime() + (k + 1) * 3_600_000 });
    expect(await prisma.coinSimModel.count()).toBe(3);
  }, 120_000);
});
