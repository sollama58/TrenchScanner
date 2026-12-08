// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, describe, expect, it } from "vitest";
import { MARKED_BOT_WALLETS, POSSIBLE_SIDE_RULES_VERSION, prisma } from "@trenchscanner/core";
import {
  isBot,
  likelyBots,
  multiKolWallets,
  possibleSides,
  rankSideWallets,
  POSSIBLE_SIDE_HOLD_MS,
  runKolSideWalletsJob,
  KOL_SIDE_READ_WARN_MS,
  type SideWallet,
} from "./kolSideWalletsJob.js";
import { PartialJobFailure } from "../scheduler.js";

describe("rankSideWallets", () => {
  it("needs the window's coins in common and half the KOL's coins, then ranks by % shared, coins in common and timing", () => {
    const ranked = rankSideWallets(
      [
        { side: "nine", shared: 9, gapSec: 2 },
        { side: "late", shared: 15, gapSec: 200 },
        { side: "close", shared: 15, gapSec: -4 },
        { side: "half", shared: 10, gapSec: 10 },
      ],
      20,
      new Map([["close", 30]]),
      10,
    );
    expect(ranked.map((r) => r.wallet)).toEqual(["close", "late", "half"]);
    expect(ranked[0]).toEqual({ wallet: "close", shared: 15, pct: 75, coins: 30, gapSec: -4 });
    // A wallet's own count is never below what it shared.
    expect(ranked[1]!.coins).toBe(15);
    // 10 of 21 is under half the KOL's coins.
    expect(rankSideWallets([{ side: "half", shared: 10, gapSec: 0 }], 21, new Map(), 5)).toEqual([]);
  });

  it("keeps the top hundred", () => {
    const pairs = Array.from({ length: 120 }, (_, i) => ({ side: `w${i}`, shared: 100 + i, gapSec: 0 }));
    const ranked = rankSideWallets(pairs, 200, new Map(), 25);
    expect(ranked).toHaveLength(100);
    expect(ranked[0]!.wallet).toBe("w119");
  });

  it("keeps a wallet a shorter window listed, whatever its figures over this one, inside the top hundred", () => {
    // 6 of 40 over 7 days is under the 15 coins and the half a 7d listing needs on its own.
    const ranked = rankSideWallets(
      [
        { side: "from24h", shared: 6, gapSec: 1 },
        { side: "own", shared: 30, gapSec: 1 },
        { side: "weak", shared: 6, gapSec: 1 },
      ],
      40,
      new Map(),
      15,
      new Set(["from24h"]),
    );
    expect(ranked.map((r) => r.wallet)).toEqual(["own", "from24h"]);
    expect(ranked[1]).toMatchObject({ shared: 6, pct: 15 });

    const pairs = Array.from({ length: 120 }, (_, i) => ({ side: `w${i}`, shared: 100 + i, gapSec: 0 }));
    const full = rankSideWallets(pairs, 200, new Map(), 25, new Set(["w0"]));
    expect(full).toHaveLength(100);
    expect(full.at(-1)!.wallet).toBe("w0");
  });

  const span = (pairs: { side: string; shared: number }[], kolCoins: number) => ({
    pairs: pairs.map((p) => ({ ...p, gapSec: 3 })),
    kolCoins,
  });
  const none = span([], 0);

  it("labels a 100% match on ten or more coins over 24 hours", () => {
    const day = [
      { side: "all10", shared: 10 },
      { side: "nine", shared: 9 },
    ];
    expect(possibleSides({ 24: span(day, 10), 48: none, 72: none })).toEqual([
      { wallet: "all10", shared: 10, pct: 100, kolCoins: 10, hours: 24 },
    ]);
    // 9 of 9 is every coin, but under ten; 10 of 11 is not every coin.
    expect(possibleSides({ 24: span(day.slice(1), 9), 48: none, 72: none })).toEqual([]);
    expect(possibleSides({ 24: span(day.slice(0, 1), 11), 48: none, 72: none })).toEqual([]);
  });

  it("labels 90% on 25 or more coins over 48 hours", () => {
    const pairs = [
      { side: "side", shared: 27 }, // 27 of 30 is 90%
      { side: "few", shared: 24 }, // under 25
      { side: "share", shared: 26 }, // 26 of 30 is 86.7%
    ];
    expect(possibleSides({ 24: none, 48: span(pairs, 30), 72: none })).toEqual([
      { wallet: "side", shared: 27, pct: 90, kolCoins: 30, hours: 48 },
    ]);
  });

  it("labels 80% on 50 or more coins over 72 hours", () => {
    const pairs = [
      { side: "side", shared: 50 }, // 50 of 62 is 80.6%
      { side: "share", shared: 49 }, // under 50
    ];
    expect(possibleSides({ 24: none, 48: none, 72: span(pairs, 62) })).toEqual([
      { wallet: "side", shared: 50, pct: 80.6, kolCoins: 62, hours: 72 },
    ]);
    // 55 of 70 is 78.6%.
    expect(possibleSides({ 24: none, 48: none, 72: span([{ side: "low", shared: 55 }], 70) })).toEqual([]);
  });

  it("labels 70% on 100 or more coins, or 65% on 200 or more, over 7 days", () => {
    // Cupsey's side wallets on 2026-10-17: 135 of his 187 coins (72%) over the week, 67% over 48h.
    expect(possibleSides({ 168: span([{ side: "side", shared: 135 }], 187) })).toEqual([
      { wallet: "side", shared: 135, pct: 72.2, kolCoins: 187, hours: 168 },
    ]);
    // 99 coins is under 100; 140 of 210 is 66.7%, under 70 and under 200 coins.
    expect(possibleSides({ 168: span([{ side: "few", shared: 99 }], 120) })).toEqual([]);
    expect(possibleSides({ 168: span([{ side: "mid", shared: 140 }], 210) })).toEqual([]);
    expect(possibleSides({ 168: span([{ side: "big", shared: 200 }], 300) })).toEqual([
      { wallet: "big", shared: 200, pct: 66.7, kolCoins: 300, hours: 168 },
    ]);
    expect(possibleSides({ 168: span([{ side: "low", shared: 250 }], 400) })).toEqual([]);
  });

  it("labels 70% on 25 or more coins over 30 days when half the wallet's own coins were with the KOL", () => {
    const span30 = (
      pairs: { side: string; shared: number }[],
      kolCoins: number,
      own: Record<string, number>,
    ) => ({
      pairs: pairs.map((p) => ({ ...p, gapSec: 0 })),
      kolCoins,
      sideCoins: new Map(Object.entries(own)),
    });
    // 2026-12-08: 65 of a KOL's 69 coins, 65 of its own 67: a side wallet the 7-day tiers missed.
    expect(possibleSides({ 720: span30([{ side: "loyal", shared: 65 }], 69, { loyal: 67 }) })).toEqual([
      { wallet: "loyal", shared: 65, pct: 94.2, kolCoins: 69, hours: 720 },
    ]);
    // 126 of the KOL's 156 coins, but 891 of its own: a busy wallet, 14% loyal.
    expect(possibleSides({ 720: span30([{ side: "busy", shared: 126 }], 156, { busy: 891 }) })).toEqual([]);
    // Under 25 coins, or under 70%.
    expect(possibleSides({ 720: span30([{ side: "few", shared: 24 }], 24, { few: 24 }) })).toEqual([]);
    expect(possibleSides({ 720: span30([{ side: "low", shared: 30 }], 50, { low: 30 }) })).toEqual([]);
    // A reader that has no own-coin counts (a wallet's bundle) never applies it.
    expect(possibleSides({ 720: span([{ side: "loyal", shared: 65 }], 69) })).toEqual([]);
  });

  it("reads a wallet labeled for three or more KOLs as a likely bot", () => {
    const label = (wallet: string, kolWallet: string) => ({ wallet, kolWallet });
    const out = multiKolWallets([
      label("copy", "Cupsey"),
      label("copy", "Decu"),
      label("copy", "Jijo"),
      label("copy", "Decu"),
      label("side", "Cupsey"),
      label("side", "Decu"),
    ]);
    expect([...out.keys()]).toEqual(["copy"]);
    expect([...out.get("copy")!].sort()).toEqual(["Cupsey", "Decu", "Jijo"]);
  });

  it("keeps the first tier a wallet meets", () => {
    const out = possibleSides({
      24: span([{ side: "w", shared: 12 }], 12),
      48: span([{ side: "w", shared: 30 }], 32),
      72: span([{ side: "w", shared: 60 }], 70),
    });
    expect(out).toEqual([{ wallet: "w", shared: 12, pct: 100, kolCoins: 12, hours: 24 }]);
  });

  it("reads a wallet strongly matched with four or more KOLs over 7 days as a likely bot", () => {
    // A copy-trade bot buys far more than any one KOL: 1,000 coins of its own here.
    const entry = (wallet: string, shared: number, pct: number, coins = 1_000): SideWallet => ({
      wallet,
      shared,
      pct,
      coins,
      gapSec: 3,
    });
    const kol = (week: SideWallet[]) => ({ "24h": [], "7d": week, "30d": [] });
    const lists = [
      kol([entry("bot", 60, 70), entry("three", 60, 70), entry("thin", 50, 90)]),
      kol([entry("bot", 55, 65), entry("three", 60, 70), entry("thin", 50, 90)]),
      kol([entry("bot", 51, 61), entry("three", 60, 70), entry("thin", 50, 90)]),
      kol([entry("bot", 80, 99), entry("weak", 80, 60), entry("thin", 50, 90)]),
    ];
    // "three" is in only three KOLs' lists; "thin" shares 50 coins, not more; "weak" is 60%, not over.
    expect([...likelyBots(lists)]).toEqual(["bot"]);

    // A wallet that bought 70% of its own coins alongside one of those KOLs is that KOL's side.
    const loyal = lists.map((l, i) => ({
      ...l,
      "7d": [...l["7d"], entry("side", i === 0 ? 135 : 60, 72, i === 0 ? 140 : 1_000)],
    }));
    expect([...likelyBots(loyal)]).toEqual(["bot"]);
    // 69% of its own coins is not enough.
    const spread = lists.map((l) => ({ ...l, "7d": [...l["7d"], entry("spread", 69, 72, 100)] }));
    expect([...likelyBots(spread)].sort()).toEqual(["bot", "spread"]);
  });

  it("reads a wallet in a large share of every coin as a bot", () => {
    expect(isBot(240, 400)).toBe(true);
    expect(isBot(190, 200)).toBe(false); // under 200 coins
    expect(isBot(250, 500)).toBe(false); // exactly 50% is not more than it
  });
});

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `side-wallet-test-${Date.now()}`;

describe.skipIf(!dbAvailable)("kol side wallets job", () => {
  afterAll(async () => {
    if (!dbAvailable) return;
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
    await prisma.kolWallet.deleteMany({ where: { wallet: { startsWith: TAG } } });
    await prisma.kolSideWallets.deleteMany({ where: { wallet: { startsWith: TAG } } });
    await prisma.kolPossibleSide.deleteMany({ where: { wallet: { startsWith: TAG } } });
    await prisma.kolSideLabelRemoval.deleteMany({ where: { kolWallet: { startsWith: TAG } } });
  });

  it("lists wallets that bought the KOL's coins within minutes of it, other KOLs left out", async () => {
    const now = Date.now();
    const kol = `${TAG}-kol`;
    const otherKol = `${TAG}-kol2`;
    const side = `${TAG}-side`;
    const far = `${TAG}-far`;
    await prisma.kolWallet.createMany({
      data: [
        { wallet: kol, name: "Test KOL", seenAt: new Date() },
        { wallet: otherKol, seenAt: new Date() },
      ],
    });
    // Thirty-one coins: one two hours ago, thirty ten days ago. The side wallet is in twenty-eight of
    // them, a minute behind; the far wallet buys an hour later, the other KOL alongside.
    const ages = [2 * 3_600_000, ...Array.from({ length: 30 }, (_, i) => 10 * 86_400_000 + i)];
    for (const [i, age] of ages.entries()) {
      const token = await prisma.token.create({ data: { mintAddress: `${TAG}-${i}` } });
      await prisma.tokenTradeTape.create({
        data: {
          tokenId: token.id,
          anchorAt: new Date(),
          reason: "called",
          status: "done",
          windowEnd: new Date(),
        },
      });
      const at = new Date(now - age);
      const rows = [
        { wallet: kol, firstBuyAt: at },
        { wallet: otherKol, firstBuyAt: new Date(at.getTime() + 5_000) },
        { wallet: far, firstBuyAt: new Date(at.getTime() + 3_600_000) },
      ];
      if (i < 28) rows.push({ wallet: side, firstBuyAt: new Date(at.getTime() + 60_000) });
      await prisma.tokenWalletActivity.createMany({
        data: rows.map((r) => ({ tokenId: token.id, buys: 1, solIn: 1, ...r })),
      });
    }

    await runKolSideWalletsJob({ now: () => now });
    const row = await prisma.kolSideWallets.findUnique({ where: { wallet: kol } });
    expect(row).toMatchObject({ coins24h: 1, coins7d: 1, coins30d: 31 });
    const sides = row!.sides as unknown as Record<string, SideWallet[]>;
    expect(sides["30d"]).toEqual([{ wallet: side, shared: 28, pct: 90.3, coins: 28, gapSec: 60 }]);
    // One coin in common in the last day or week is under the five or fifteen a listing needs.
    expect(sides["24h"]).toEqual([]);
    expect(sides["7d"]).toEqual([]);

    // The same tapes a minute later: nothing changed, so nothing is rewritten and the row keeps
    // the run that wrote it.
    const again = await runKolSideWalletsJob({ now: () => now + 60_000 });
    expect(again.written).toBe(0);
    expect(await prisma.kolSideWallets.findUnique({ where: { wallet: kol } })).toEqual(row);
    expect(again).toMatchObject({
      kolsReadMs: expect.any(Number),
      pairsReadMs: expect.any(Number),
      sidesReadMs: expect.any(Number),
    });

    // Near the reads' statement bound the run still writes, and is kept with a warning.
    const slow = await runKolSideWalletsJob({ now: () => now + 120_000, warnAtMs: 0 }).catch(
      (e: unknown) => e,
    );
    expect(slow).toBeInstanceOf(PartialJobFailure);
    expect((slow as PartialJobFailure).message).toMatch(/slowest read took \d+s of the 600s bound/);
    expect((slow as PartialJobFailure).meta).toMatchObject({ kols: again.kols, written: 0 });
    expect(KOL_SIDE_READ_WARN_MS).toBe(420_000);
  });

  it("folds a Known Side into its KOL's row: no entry of its own, each coin counted once", async () => {
    const now = Date.now();
    const kol = `${TAG}-kol`;
    const knownSide = `${TAG}-kol2`;
    await prisma.kolWallet.update({ where: { wallet: knownSide }, data: { mainWallet: kol } });
    await runKolSideWalletsJob({ now: () => now });
    expect(await prisma.kolSideWallets.findUnique({ where: { wallet: knownSide } })).toBeNull();
    const row = await prisma.kolSideWallets.findUnique({ where: { wallet: kol } });
    expect(row).toMatchObject({ coins24h: 1, coins7d: 1, coins30d: 31 });
    const sides = row!.sides as unknown as Record<string, SideWallet[]>;
    expect(sides["30d"]!.map((s) => s.wallet)).toEqual([`${TAG}-side`]);
    expect(await prisma.kolPossibleSide.count({ where: { kolWallet: knownSide } })).toBe(0);
  });

  it("keeps a possible-side label 90 days past the last run it qualified, then drops it", async () => {
    const now = Date.now();
    const kol = `${TAG}-holdkol`;
    const recent = `${TAG}-held`;
    const old = `${TAG}-expired`;
    await prisma.kolWallet.create({ data: { wallet: kol, name: "Hold KOL", seenAt: new Date() } });
    const row = (wallet: string, ageMs: number) => ({
      wallet,
      kolWallet: kol,
      pct: 100,
      shared: 10,
      kolCoins: 10,
      hours: 24,
      computedAt: new Date(now - ageMs),
      rulesVersion: POSSIBLE_SIDE_RULES_VERSION,
    });
    await prisma.kolPossibleSide.createMany({
      data: [row(recent, POSSIBLE_SIDE_HOLD_MS - 3_600_000), row(old, POSSIBLE_SIDE_HOLD_MS + 3_600_000)],
    });

    // Neither qualifies on this run (no tape for this KOL).
    await runKolSideWalletsJob({ now: () => now });
    const left = await prisma.kolPossibleSide.findMany({ where: { kolWallet: kol } });
    expect(left.map((r) => r.wallet)).toEqual([recent]);
  });

  it("never drops a high-confidence label for age", async () => {
    const now = Date.now();
    const kol = `${TAG}-strongkol`;
    await prisma.kolWallet.create({ data: { wallet: kol, name: "Strong KOL", seenAt: new Date() } });
    const row = (wallet: string, highConfidence: boolean) => ({
      wallet,
      kolWallet: kol,
      pct: 100,
      shared: highConfidence ? 30 : 10,
      kolCoins: 30,
      hours: 24,
      computedAt: new Date(now - POSSIBLE_SIDE_HOLD_MS - 30 * 86_400_000),
      rulesVersion: POSSIBLE_SIDE_RULES_VERSION,
      highConfidence,
    });
    await prisma.kolPossibleSide.createMany({
      data: [row(`${TAG}-strong`, true), row(`${TAG}-weak`, false)],
    });

    await runKolSideWalletsJob({ now: () => now });
    const left = await prisma.kolPossibleSide.findMany({ where: { kolWallet: kol } });
    expect(left.map((r) => r.wallet)).toEqual([`${TAG}-strong`]);
    // No tracked buy in 30 days, but it holds a label: it keeps a row, so the checker lists it.
    expect(await prisma.kolSideWallets.findUnique({ where: { wallet: kol } })).toMatchObject({
      coins30d: 0,
      sides: { "30d": [] },
    });
  });

  it("takes every label from a wallet labeled for three or more KOLs, as a likely bot", async () => {
    const now = Date.now();
    const copy = `${TAG}-multicopy`;
    const kols = [1, 2, 3].map((i) => `${TAG}-multikol${i}`);
    await prisma.kolWallet.createMany({ data: kols.map((wallet) => ({ wallet, seenAt: new Date() })) });
    await prisma.kolPossibleSide.createMany({
      data: kols.map((kolWallet) => ({
        wallet: copy,
        kolWallet,
        pct: 100,
        shared: 30,
        kolCoins: 30,
        hours: 48,
        computedAt: new Date(now - 86_400_000),
        rulesVersion: POSSIBLE_SIDE_RULES_VERSION,
        highConfidence: true,
      })),
    });

    await runKolSideWalletsJob({ now: () => now });
    expect(await prisma.kolPossibleSide.count({ where: { wallet: copy } })).toBe(0);
    expect(await prisma.sideWalletBot.findUnique({ where: { wallet: copy } })).toMatchObject({
      reason: "likelyBot",
      kols: [...kols].sort(),
    });
    expect(await prisma.kolSideLabelRemoval.count({ where: { wallet: copy, held: true } })).toBe(3);

    // Next hour it holds a label for one KOL again: the labels taken last run still count, so it
    // stays a likely bot and loses this one too.
    await prisma.kolPossibleSide.create({
      data: {
        wallet: copy,
        kolWallet: kols[0]!,
        pct: 100,
        shared: 30,
        kolCoins: 30,
        hours: 48,
        computedAt: new Date(now),
        rulesVersion: POSSIBLE_SIDE_RULES_VERSION,
        highConfidence: true,
      },
    });
    await runKolSideWalletsJob({ now: () => now + 3_600_000 });
    expect(await prisma.kolPossibleSide.count({ where: { wallet: copy } })).toBe(0);
    await prisma.sideWalletBot.deleteMany({ where: { wallet: copy } });
  });

  it("drops a held label earned under older rules, even inside the hold", async () => {
    const now = Date.now();
    const kol = `${TAG}-oldrules`;
    await prisma.kolWallet.create({ data: { wallet: kol, name: "Old Rules KOL", seenAt: new Date() } });
    const row = (wallet: string, rulesVersion: number) => ({
      wallet,
      kolWallet: kol,
      pct: 100,
      shared: 10,
      kolCoins: 10,
      hours: 24,
      computedAt: new Date(now - 3_600_000),
      rulesVersion,
    });
    await prisma.kolPossibleSide.createMany({
      data: [row(`${TAG}-current`, POSSIBLE_SIDE_RULES_VERSION), row(`${TAG}-stale`, 0)],
    });

    await runKolSideWalletsJob({ now: () => now });
    const left = await prisma.kolPossibleSide.findMany({ where: { kolWallet: kol } });
    expect(left.map((r) => r.wallet)).toEqual([`${TAG}-current`]);
  });

  it("records the marked bots and the side labels it takes from them, keeping the first time", async () => {
    const now = Date.now();
    const kol = `${TAG}-botkol`;
    const marked = [...MARKED_BOT_WALLETS][0]!;
    await prisma.kolWallet.create({ data: { wallet: kol, name: "Bot KOL", seenAt: new Date() } });
    await prisma.kolPossibleSide.create({
      data: {
        wallet: marked,
        kolWallet: kol,
        pct: 100,
        shared: 11,
        kolCoins: 11,
        hours: 24,
        computedAt: new Date(now - 3_600_000),
        rulesVersion: POSSIBLE_SIDE_RULES_VERSION,
      },
    });

    const meta = await runKolSideWalletsJob({ now: () => now });
    expect(meta.removedLabels).toBeGreaterThanOrEqual(1);
    expect(await prisma.kolPossibleSide.count({ where: { wallet: marked, kolWallet: kol } })).toBe(0);
    const bot = await prisma.sideWalletBot.findUnique({ where: { wallet: marked } });
    expect(bot).toMatchObject({ reason: "marked", computedAt: new Date(now) });
    const removal = await prisma.kolSideLabelRemoval.findUnique({
      where: { wallet_kolWallet: { wallet: marked, kolWallet: kol } },
    });
    expect(removal).toMatchObject({ reason: "marked", held: true, pct: 100, shared: 11, hours: 24 });

    // A later run with nothing left to remove keeps the removal as it was, and the bot's first sighting.
    await runKolSideWalletsJob({ now: () => now + 3_600_000 });
    expect(
      await prisma.kolSideLabelRemoval.findUnique({
        where: { wallet_kolWallet: { wallet: marked, kolWallet: kol } },
      }),
    ).toEqual(removal);
    const again = await prisma.sideWalletBot.findUnique({ where: { wallet: marked } });
    expect(again).toMatchObject({ firstSeenAt: bot!.firstSeenAt, computedAt: new Date(now + 3_600_000) });
  });
});
