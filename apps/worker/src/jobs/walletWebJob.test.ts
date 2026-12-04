// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, describe, expect, it } from "vitest";
import { BEHAVIOUR_TYPES, prisma } from "@trenchscanner/core";
import { runWalletWebJob } from "./walletWebJob.js";
import { refreshWebBook, resetWebBook, webBookLookup, webBookSettled } from "./webBook.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `wallet-web-test-${Date.now()}`;
const LAUNCH = new Date("2026-11-20T10:00:00Z");

describe.skipIf(!dbAvailable)("wallet web job", () => {
  afterAll(async () => {
    if (!dbAvailable) return;
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
    await prisma.walletWeb.deleteMany({ where: { wallet: { startsWith: TAG } } });
    await prisma.walletBehaviour.deleteMany({ where: { wallet: { startsWith: TAG } } });
  });

  it("builds webs from wallets trading the same coins within seconds, types the busy loners, and the scanner reads both", async () => {
    const w = (name: string) => `${TAG}-${name}`;
    const at = (sec: number) => new Date(LAUNCH.getTime() + sec * 1000);
    // Five coins. `a` and `b` buy coins 0-3 a second apart and sell them together a minute later
    // (a web; `a` created coin 0). `c` buys every coin alone, long after them, and sells 30 s on
    // (typed, in no web). `d` buys three coins far from anyone: paired with nobody, too few to type.
    for (let i = 0; i < 5; i++) {
      const token = await prisma.token.create({ data: { mintAddress: `${TAG}-${i}` } });
      await prisma.tokenTradeTape.create({
        data: {
          tokenId: token.id,
          anchorAt: at(600),
          reason: "called",
          status: "done",
          windowEnd: at(1800),
          launchAt: LAUNCH,
          creator: i === 0 ? w("a") : null,
        },
      });
      const rows: { wallet: string; buy: number; sell: number | null; creator?: boolean }[] = [
        { wallet: w("c"), buy: 300 + i * 20, sell: 330 + i * 20 },
      ];
      if (i < 4) {
        rows.push({ wallet: w("a"), buy: 10, sell: 70, creator: i === 0 });
        rows.push({ wallet: w("b"), buy: 11, sell: 71 });
      }
      if (i < 3) rows.push({ wallet: w("d"), buy: 900 + i * 50, sell: null });
      for (const r of rows)
        await prisma.tokenWalletActivity.create({
          data: {
            tokenId: token.id,
            wallet: r.wallet,
            buys: 1,
            sells: r.sell === null ? 0 : 1,
            solIn: 0.2,
            solOut: r.sell === null ? 0 : 0.18,
            tokensBought: 5_000_000,
            tokensSold: r.sell === null ? 0 : 5_000_000,
            firstBuyAt: at(r.buy),
            firstSellAt: r.sell === null ? null : at(r.sell),
            isCreator: r.creator ?? false,
          },
        });
    }

    const meta = await runWalletWebJob({ now: () => LAUNCH.getTime() + 3_600_000 });
    expect(meta.webs).toBeGreaterThanOrEqual(1);
    const webs = await prisma.walletWeb.findMany({
      where: { wallet: { startsWith: TAG } },
      orderBy: { wallet: "asc" },
    });
    expect(webs.map((r) => [r.wallet, r.webId, r.size, r.creatorTied, r.coins])).toEqual([
      [w("a"), w("a"), 2, true, 4],
      [w("b"), w("a"), 2, true, 4],
    ]);
    const types = await prisma.walletBehaviour.findMany({ where: { wallet: { startsWith: TAG } } });
    expect(types.map((r) => r.wallet)).toEqual([w("c")]);
    expect(BEHAVIOUR_TYPES).toContain(types[0]!.type);
    expect(types[0]!.coins).toBe(5);

    // The scanner's copy: unknown before its first load, then the web and the type.
    resetWebBook();
    expect(webBookLookup()).toBeUndefined();
    refreshWebBook();
    await webBookSettled();
    const lookup = webBookLookup();
    expect(lookup?.(w("b"))).toMatchObject({ webId: w("a"), creatorTied: true });
    expect(lookup?.(w("c"))).toEqual({ type: types[0]!.type });
    expect(lookup?.(w("d"))).toBeUndefined();

    // A second run on the same tape changes no row.
    const again = await runWalletWebJob({ now: () => LAUNCH.getTime() + 7_200_000 });
    expect(again.webWallets).toBe(meta.webWallets);
  });
});
