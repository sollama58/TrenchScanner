import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "./db.js";
import { meteredFetch, withApiFeature } from "./apiUsage.js";
import {
  HELIUS_GOVERNOR_ROW,
  HELIUS_SHED_TTL_MS,
  heliusFeatureTier,
  heliusGovernorStatus,
  heliusShedLevel,
  heliusShedsFeature,
  nextHeliusShedLevel,
  publishHeliusShedLevel,
  resetHeliusGovernor,
  shedsHeliusFeature,
  syncHeliusShedLevel,
} from "./heliusGovernor.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const helius = "https://mainnet.helius-rpc.com/?api-key=secret";
const rpcBody = (method: string) => JSON.stringify({ jsonrpc: "2.0", id: "1", method, params: [] });

describe("the governor's tiers", () => {
  it("names display and training features as the panel lists them, and keeps the rest", () => {
    expect(heliusFeatureTier("candle-chain-fill")).toBe("display");
    expect(heliusFeatureTier("wallet-names")).toBe("display");
    expect(heliusFeatureTier("api /wallets/names/wallet-names")).toBe("display");
    expect(heliusFeatureTier("newpairs-holders")).toBe("display");
    expect(heliusFeatureTier("trade-tape")).toBe("training");
    expect(heliusFeatureTier("scan/walletBackfill")).toBe("training");
    // Decision reads, trading and anything unknown are kept.
    for (const f of ["scan/wallets", "scan/liveTape", "entry-fast-path/snipers", "api /pro/trade/send", "x"])
      expect(heliusFeatureTier(f)).toBe("keep");
  });

  it("sheds display at level 1, training too at level 2, never keep", () => {
    expect(shedsHeliusFeature(0, "candle-chain-fill")).toBe(false);
    expect(shedsHeliusFeature(1, "candle-chain-fill")).toBe(true);
    expect(shedsHeliusFeature(1, "trade-tape")).toBe(false);
    expect(shedsHeliusFeature(2, "trade-tape")).toBe(true);
    expect(shedsHeliusFeature(2, "scan/wallets")).toBe(false);
  });
});

describe("nextHeliusShedLevel", () => {
  const at = (
    prev: 0 | 1 | 2,
    cycleCredits: number,
    projectedCycle: number,
    ceiling: number | null = 20_000_000,
  ) => nextHeliusShedLevel(prev, { ceiling, cycleCredits, projectedCycle });

  it("sheds nothing without a ceiling or under it", () => {
    expect(at(0, 9e6, 99e6, null)).toBe(0);
    expect(at(0, 5e6, 19e6)).toBe(0);
  });

  it("sheds display past the ceiling, training past 1.25x or at 90% spent", () => {
    expect(at(0, 5e6, 21e6)).toBe(1);
    expect(at(0, 5e6, 25e6)).toBe(2);
    expect(at(0, 18e6, 19e6)).toBe(2);
  });

  it("steps down only once the projection is 10% under the line that raised it", () => {
    expect(at(1, 5e6, 19e6)).toBe(1);
    expect(at(1, 5e6, 17.9e6)).toBe(0);
    expect(at(2, 5e6, 23e6)).toBe(2);
    expect(at(2, 5e6, 22e6)).toBe(1);
  });
});

describe("shedding at the meter", () => {
  beforeEach(() => resetHeliusGovernor());
  afterAll(async () => {
    if (dbAvailable) await prisma.systemHeartbeat.deleteMany({ where: { job: HELIUS_GOVERNOR_ROW } });
    resetHeliusGovernor();
  });

  it("refuses a shed feature's billed Helius calls without sending them, and nothing else", async () => {
    let sent = 0;
    const f = meteredFetch((async () => {
      sent += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch);
    await publishHeliusShedLevel(1).catch(() => false);
    expect(heliusShedLevel()).toBe(1);

    const shed = await withApiFeature("candle-chain-fill", () =>
      f(helius, { method: "POST", body: rpcBody("getTransactionsForAddress") }),
    );
    expect(shed.status).toBe(429);
    expect(await shed.text()).toContain("shed by the Helius governor");
    expect(sent).toBe(0);
    expect(heliusGovernorStatus().shedCalls).toBe(1);

    // A kept feature, a level-2 feature at level 1, and another provider all go out.
    await withApiFeature("scan", () => f(helius, { method: "POST", body: rpcBody("getBalance") }));
    await withApiFeature("trade-tape", () => f(helius, { method: "POST", body: rpcBody("getBalance") }));
    await withApiFeature("candle-chain-fill", () => f("https://api.rugcheck.xyz/v1/x"));
    expect(sent).toBe(3);
  });

  it("lets a level lapse when nobody renews it", async () => {
    const now = Date.now();
    await publishHeliusShedLevel(2, now).catch(() => false);
    expect(heliusShedsFeature("trade-tape", now + HELIUS_SHED_TTL_MS - 1)).toBe(true);
    expect(heliusShedsFeature("trade-tape", now + HELIUS_SHED_TTL_MS)).toBe(false);
  });
});

describe.skipIf(!dbAvailable)("the level shared through the database", () => {
  afterAll(async () => {
    await prisma.systemHeartbeat.deleteMany({ where: { job: HELIUS_GOVERNOR_ROW } });
    resetHeliusGovernor();
  });

  it("takes on a newer level another process published", async () => {
    resetHeliusGovernor();
    const now = Date.now();
    const meta = { level: 2, setAt: now };
    await prisma.systemHeartbeat.upsert({
      where: { job: HELIUS_GOVERNOR_ROW },
      create: { job: HELIUS_GOVERNOR_ROW, lastRunAt: new Date(now), meta },
      update: { meta },
    });
    await syncHeliusShedLevel();
    expect(heliusShedLevel(now)).toBe(2);
  });
});
