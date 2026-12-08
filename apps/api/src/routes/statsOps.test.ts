// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnv, prisma, type Env } from "@trenchscanner/core";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../server.js";
import { isOpsRead, maskActorWallets, OPS_READS, scrubSecrets } from "./statsOps.js";

const TOKEN = "stats-ops-test-token-0123456789abcdef01234567";

describe("maskActorWallets", () => {
  // A made-up address of the right shape: never a real wallet in a test.
  const wallet = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

  it("shortens an admin's wallet in the fields that record who acted", () => {
    const out = maskActorWallets(
      JSON.stringify({ desk: { updatedBy: wallet, mode: "paper" }, last: { requestedBy: wallet } }),
    );
    expect(out).not.toContain(wallet);
    expect(JSON.parse(out)).toEqual({
      desk: { updatedBy: "9xQe…VFin", mode: "paper" },
      last: { requestedBy: "9xQe…VFin" },
    });
  });

  it("leaves coin mints, other fields and non-wallet actors alone", () => {
    const text = JSON.stringify({
      mint: wallet,
      graduatedMint: wallet,
      updatedBy: null,
      requestedBy: "system",
    });
    expect(maskActorWallets(text)).toBe(text);
  });
});

describe("scrubSecrets", () => {
  it("redacts keyed URLs, userinfo and bare keys", () => {
    const out = scrubSecrets(
      JSON.stringify({
        a: "fetch failed https://mainnet.helius-rpc.com/?api-key=abcdef0123456789abcdef",
        b: "Can't reach postgresql://user:hunter2hunter2@dpg-x.render.com:5432/db",
        c: "key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA used",
        d: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz",
        e: 'password="correcthorsebatterystaple"',
      }),
    );
    for (const secret of [
      "abcdef0123456789abcdef",
      "hunter2hunter2",
      "sk-ant-api03-AAAA",
      "abcdefghijklmnopqrstuvwxyz",
      "correcthorsebatterystaple",
    ]) {
      expect(out).not.toContain(secret);
    }
  });

  it("redacts bot tokens, Basic values, AWS ids and env-style names, in text and in JSON", () => {
    // Made-up values only.
    const cases = {
      telegramUrl:
        "fetch failed https://api.telegram.org/bot1234567890:AAFakeFakeFakeFakeFakeFake_FAKE/sendPhoto",
      telegramBare: "bot token 1234567890:AAFakeFakeFakeFakeFakeFake_FAKE rejected",
      jupiterHeader: "x-api-key: 0f0f0f0f-aaaa-bbbb-cccc-0123456789ab",
      basic: "authorization: Basic Y21mYWtlOnNlY3JldGZha2VmYWtlZmFrZQ==",
      awsSecret: "TRADING_AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYFAKEFAKE",
      awsId: "id AKIAFAKEFAKEFAKEFAKE used",
      vapid: "WEB_PUSH_PRIVATE_KEY=UUxI4O8-FbRouAevSmBQ6o18hgE4nSG3qwvJTfKc-FAKE",
      quicknode: "https://cool-name.solana-mainnet.quiknode.pro/0123456789abcdef0123456789abcdef01234567/",
    };
    const secrets = [
      "AAFakeFakeFakeFakeFakeFake_FAKE",
      "0f0f0f0f-aaaa-bbbb-cccc-0123456789ab",
      "Y21mYWtlOnNlY3JldGZha2VmYWtlZmFrZQ==",
      "wJalrXUtnFEMI",
      "AKIAFAKEFAKEFAKEFAKE",
      "UUxI4O8-FbRouAevSmBQ6o18hgE4nSG3qwvJTfKc-FAKE",
      "0123456789abcdef0123456789abcdef01234567",
      "FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE",
    ];
    for (const text of [
      ...Object.values(cases),
      JSON.stringify({ ...cases, STATS_API_TOKEN: "FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE" }),
      JSON.stringify({ headers: { "x-api-key": "0f0f0f0f-aaaa-bbbb-cccc-0123456789ab" } }),
    ]) {
      const out = scrubSecrets(text);
      for (const secret of secrets) expect(out, text).not.toContain(secret);
    }
    // The bot id alone, a chat id or a timestamp is not a token.
    expect(scrubSecrets("chat 1234567890: sent 12 at 1730000000000")).toBe(
      "chat 1234567890: sent 12 at 1730000000000",
    );
  });

  it("leaves plain URLs and mints alone", () => {
    const text = JSON.stringify({
      imageUrl: "https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG",
      mint: "So11111111111111111111111111111111111111112",
    });
    expect(scrubSecrets(text)).toBe(text);
  });
});

describe("isOpsRead", () => {
  it("allows only the listed reads, by GET or HEAD", () => {
    expect(isOpsRead("GET", "/stats/ops/worker")).toBe(true);
    expect(isOpsRead("HEAD", "/stats/ops/fdsa/")).toBe(true);
    expect(isOpsRead(["GET", "HEAD"], "/stats/ops/models/:seat/calls")).toBe(true);
    expect(isOpsRead("PUT", "/stats/ops/ai/switch")).toBe(false);
    expect(isOpsRead("GET", "/stats/ops/accounts")).toBe(false);
    expect(isOpsRead("GET", "/stats/ops/filters")).toBe(false);
    expect(isOpsRead("PATCH", "/stats/ops/fdsa")).toBe(false);
    expect(isOpsRead("POST", "/stats/ops/jobs/run-now")).toBe(false);
  });
});

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);

describe.skipIf(!dbAvailable)("/stats/ops", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const env: Env = { ...loadEnv(), STATS_API_TOKEN: TOKEN };
    app = await buildServer(env);
  });

  afterAll(async () => {
    await app?.close();
  });

  const get = (url: string, auth = `Bearer ${TOKEN}`) =>
    app.inject({ method: "GET", url, headers: { authorization: auth } });

  it("refuses a request without the token", async () => {
    expect((await get("/stats/ops/worker", "")).statusCode).toBe(401);
    expect((await get("/stats/ops/worker", "Bearer wrong-token-wrong-token-wrong-token")).statusCode).toBe(
      401,
    );
  });

  // The cheap reads; the heavy aggregates (hit rates, storage, feed-sim) are the admin
  // panel's own builders, covered by their own tests.
  it.each([
    "/stats/ops/",
    "/stats/ops/errors?hours=24",
    "/stats/ops/trainer",
    "/stats/ops/job-runs?job=cleanup&days=7",
    "/stats/ops/overview",
    "/stats/ops/worker",
    "/stats/ops/ai",
    "/stats/ops/alerts?limit=5",
    "/stats/ops/training",
    "/stats/ops/jobs/run-now",
    "/stats/ops/curator/retrain",
    "/stats/ops/fdsa",
    "/stats/ops/fdsa/reviews",
    "/stats/ops/fdsa/lab",
    "/stats/ops/fdsa/replay",
    "/stats/ops/models/ranking?days=1&kind=entry",
    "/stats/ops/api-usage",
    "/stats/ops/api-usage/helius",
    "/stats/ops/api-usage/trade-tape",
  ])("%s answers the token", async (url) => {
    const res = await get(url);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("leaves the fits' metrics out of /trainer on metrics=false", async () => {
    const res = await get("/stats/ops/trainer?metrics=false&limit=5");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain("evalMetrics");
    expect((await get("/stats/ops/trainer?metrics=maybe")).statusCode).toBe(400);
  });

  it("reads back the job run history, newest first, and refuses a bad job name", async () => {
    const job = `cleanup-${Date.now()}`.slice(0, 40);
    await prisma.jobRun.createMany({
      data: [
        {
          job,
          startedAt: new Date(Date.now() - 3 * 3_600_000),
          finishedAt: new Date(Date.now() - 2 * 3_600_000),
          success: true,
          error: "cleanup: 1 stage(s) failed: candles",
          counts: { deletedTokens: 10 },
        },
        {
          job,
          startedAt: new Date(Date.now() - 2 * 60_000),
          finishedAt: new Date(Date.now() - 60_000),
          success: true,
        },
      ],
    });
    const res = await get(`/stats/ops/job-runs?job=${job}`);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { runs: { error: string | null; counts: unknown }[] };
    expect(body.runs.map((r) => r.error)).toEqual([null, "cleanup: 1 stage(s) failed: candles"]);
    expect(body.runs[1]!.counts).toEqual({ deletedTokens: 10 });
    expect((await get("/stats/ops/job-runs?job=DROP%20TABLE")).statusCode).toBe(400);
    await prisma.jobRun.deleteMany({ where: { job } });
  });

  it("reads a KOL's side wallets: its co-buyers below the list cutoffs, its labels", async () => {
    // Made-up addresses of the right shape: never real wallets in a test.
    const kol = "KoLDiag1111111111111111111111111111111111111";
    const side = "SideDiag111111111111111111111111111111111111";
    const now = Date.now();
    const tokens = [0, 1, 2].map((i) => `side-diag-token-${i}`);
    await prisma.kolWallet.create({ data: { wallet: kol, name: "DiagKol", seenAt: new Date() } });
    for (const [i, id] of tokens.entries()) {
      await prisma.token.create({ data: { id, mintAddress: `SideDiagMint${i}`, symbol: "D", name: "D" } });
      await prisma.tokenTradeTape.create({
        data: { tokenId: id, status: "done", reason: "called", anchorAt: new Date(), windowEnd: new Date() },
      });
      const at = new Date(now - (i + 1) * 3_600_000);
      await prisma.tokenWalletActivity.createMany({
        data: [
          { tokenId: id, wallet: kol, buys: 1, firstBuyAt: at },
          { tokenId: id, wallet: side, buys: 1, firstBuyAt: new Date(at.getTime() + 20_000) },
        ],
      });
    }
    await prisma.kolPossibleSide.create({
      data: { wallet: side, kolWallet: kol, pct: 100, shared: 3, kolCoins: 3, computedAt: new Date() },
    });
    try {
      const res = await get(`/stats/ops/side-wallets/${kol}`);
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as {
        main: string;
        buys: { wallet: string; taped30: number }[];
        candidates: { wallet: string; shared30d: number; medianGapSec: number; loyalty30d: number }[];
        labels: { count: number };
      };
      expect(body.main).toBe(kol);
      expect(body.buys).toEqual([expect.objectContaining({ wallet: kol, taped30: 3 })]);
      expect(body.candidates).toEqual([
        expect.objectContaining({ wallet: side, shared30d: 3, medianGapSec: 20, loyalty30d: 100 }),
      ]);
      expect(body.labels.count).toBe(1);
      expect((await get("/stats/ops/side-wallets/not-an-address")).statusCode).toBe(400);
      expect((await get("/stats/ops/side-wallets?limit=5")).statusCode).toBe(200);
    } finally {
      await prisma.kolPossibleSide.deleteMany({ where: { kolWallet: kol } });
      await prisma.token.deleteMany({ where: { id: { in: tokens } } });
      await prisma.kolWallet.deleteMany({ where: { wallet: kol } });
    }
  });

  it("lists every read on its index", async () => {
    const res = await get("/stats/ops/");
    const body = res.json() as { reads: string[] };
    expect(body.reads.length).toBe(OPS_READS.length - 1);
  });

  it("serves no write, whatever the token", async () => {
    const auth = { authorization: `Bearer ${TOKEN}` };
    const writes = [
      { method: "PUT" as const, url: "/stats/ops/ai/switch", payload: { state: "off" } },
      { method: "POST" as const, url: "/stats/ops/confirm", payload: {} },
      { method: "PATCH" as const, url: "/stats/ops/fdsa", payload: { running: false } },
      { method: "POST" as const, url: "/stats/ops/fdsa/reset", payload: {} },
      { method: "POST" as const, url: "/stats/ops/jobs/run-now", payload: { job: "scan" } },
      { method: "POST" as const, url: "/stats/ops/curator/retrain", payload: {} },
      { method: "POST" as const, url: "/stats/ops/api-usage/helius-credits-restored", payload: {} },
    ];
    const before = await prisma.jobRunRequest.count();
    for (const w of writes) {
      const res = await app.inject({ ...w, headers: auth });
      expect(res.statusCode, `${w.method} ${w.url}`).toBe(404);
    }
    expect(await prisma.jobRunRequest.count()).toBe(before);
  });

  it("leaves out the reads that carry users' wallets", async () => {
    expect((await get("/stats/ops/accounts")).statusCode).toBe(404);
    expect((await get("/stats/ops/filters")).statusCode).toBe(404);
  });
});

describe.skipIf(!dbAvailable)("/stats/ops without a token configured", () => {
  it("is absent", async () => {
    const app = await buildServer({ ...loadEnv(), STATS_API_TOKEN: "" });
    try {
      const res = await app.inject({ method: "GET", url: "/stats/ops/worker" });
      expect(res.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
