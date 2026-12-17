// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnv, prisma, type Env } from "@trenchscanner/core";
import { buildServer } from "../server.js";
import { createSessionSigner, SESSION_COOKIE_NAME } from "../auth/session.js";

const ADMIN_WALLET = "AdminOps111111111111111111111111111111111111";
const OTHER_WALLET = "NotAdminOps11111111111111111111111111111111";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const userIds: Record<"admin" | "other", string> = { admin: "", other: "" };

/** The Admin tab's reads: each must answer an admin and refuse anyone else. */
const ROUTES = [
  "/admin/overview",
  "/admin/worker",
  "/admin/hit-rates?days=7",
  "/admin/db",
  "/admin/storage",
  "/admin/api",
  "/admin/ai",
  "/admin/alerts?limit=10",
  "/admin/accounts?limit=10",
  "/admin/tokensage?days=1",
  "/admin/screen?hours=1",
  "/admin/screen/rejections?minutes=60",
  "/admin/training",
  "/admin/filters",
  "/admin/lookups",
];

async function call(url: string, as: "admin" | "other", put?: unknown) {
  const env: Env = { ...loadEnv(), ADMIN_WALLET_ADDRESSES: ADMIN_WALLET };
  const app = await buildServer(env);
  try {
    const cookie = await createSessionSigner(env.JWT_SECRET, env.SESSION_TTL_HOURS).sign({
      userId: userIds[as],
      walletAddress: as === "admin" ? ADMIN_WALLET : OTHER_WALLET,
    });
    return await app.inject({
      method: put === undefined ? "GET" : "PUT",
      url,
      cookies: { [SESSION_COOKIE_NAME]: cookie },
      ...(put === undefined ? {} : { payload: put as object }),
    });
  } finally {
    await app.close();
  }
}

describe.skipIf(!dbAvailable)("admin panel routes", () => {
  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { walletAddress: { in: [ADMIN_WALLET, OTHER_WALLET] } } });
    userIds.admin = (await prisma.user.create({ data: { walletAddress: ADMIN_WALLET } })).id;
    userIds.other = (await prisma.user.create({ data: { walletAddress: OTHER_WALLET } })).id;
  });

  afterAll(async () => {
    if (dbAvailable)
      await prisma.user.deleteMany({ where: { walletAddress: { in: [ADMIN_WALLET, OTHER_WALLET] } } });
  });

  it.each(ROUTES)("%s answers an admin", async (url) => {
    const res = await call(url, "admin");
    expect(res.statusCode, res.body).toBe(200);
  });

  it.each(ROUTES)("%s refuses a non-admin", async (url) => {
    const res = await call(url, "other");
    expect(res.statusCode).toBe(403);
  });

  it("lists the admin's own account with admin access", async () => {
    const res = await call("/admin/accounts?limit=200", "admin");
    const rows = res.json() as { walletAddress: string; access: string }[];
    expect(rows.find((r) => r.walletAddress === ADMIN_WALLET)?.access).toBe("admin");
    expect(rows.find((r) => r.walletAddress === OTHER_WALLET)?.access).toBe("none");
  });

  it("attaches each alert's newest AI review, not its first", async () => {
    // One statement over the page's ids rather than a nested take: 1, which Prisma emits as a
    // window function over every review the listed alerts ever had.
    const tag = `admin-ops-alerts-${Date.now()}`;
    const token = await prisma.token.create({ data: { mintAddress: `${tag}-mint`, symbol: "ADM" } });
    const alert = await prisma.curatedAlert.create({
      data: { tokenId: token.id, source: tag, confidence: 80, anchorPriceUsd: 1, anchorMcapUsd: 50_000 },
    });
    const review = (decision: string, createdAt: Date) =>
      prisma.aiReview.create({
        data: {
          tokenId: token.id,
          curatedAlertId: alert.id,
          createdAt,
          mode: "shadow",
          model: "test",
          decision,
          latencyMs: 1,
          anchorPriceUsd: 1,
          anchorMcapUsd: 50_000,
        },
      });
    try {
      await review("skip", new Date(Date.now() - 60_000));
      await review("buy", new Date());
      const res = await call("/admin/alerts?limit=200", "admin");
      const rows = res.json() as { id: string; ai: { decision: string } | null }[];
      expect(rows.find((r) => r.id === alert.id)?.ai).toEqual({ decision: "buy", probability2x: null });
    } finally {
      await prisma.aiReview.deleteMany({ where: { tokenId: token.id } });
      await prisma.curatedAlert.delete({ where: { id: alert.id } });
      await prisma.token.delete({ where: { id: token.id } });
    }
  });

  it("reports the worker's full error text, which the public route truncates", async () => {
    const job = `admin-ops-test-${Date.now()}`;
    const long = "x".repeat(500);
    await prisma.systemHeartbeat.create({ data: { job, lastRunAt: new Date(), lastError: long } });
    try {
      const res = await call("/admin/worker", "admin");
      const row = (res.json() as { jobs: { job: string; lastError: string }[] }).jobs.find(
        (j) => j.job === job,
      );
      expect(row?.lastError).toBe(long);
      // The spend and run-out figures the public /health/worker no longer carries (2026-12-17).
      expect(res.json()).toHaveProperty("aiBudget.capUsd");
      expect(res.json()).toHaveProperty("heliusPlan");
      expect(res.json()).toHaveProperty("inputWatch");
    } finally {
      await prisma.systemHeartbeat.delete({ where: { job } });
    }
  });

  it("counts only live whitelist entries on the Subscriptions tab, as the Overview does", async () => {
    const tag = `AdminOpsWl${Date.now()}`;
    const whitelisted = async () =>
      ((await call("/admin/subscriptions/stats", "admin")).json() as { whitelisted: number }).whitelisted;
    const before = await whitelisted();
    await prisma.whitelist.createMany({
      data: [
        { walletAddress: `${tag}-forever`, addedBy: ADMIN_WALLET },
        {
          walletAddress: `${tag}-trial`,
          addedBy: ADMIN_WALLET,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
        {
          walletAddress: `${tag}-expired`,
          addedBy: ADMIN_WALLET,
          expiresAt: new Date(Date.now() - 86_400_000),
        },
      ],
    });
    try {
      expect(await whitelisted()).toBe(before + 2);
    } finally {
      await prisma.whitelist.deleteMany({ where: { walletAddress: { startsWith: tag } } });
    }
  });

  it("sets the AI reviewer switch for an admin only, and reports it on /admin/ai", async () => {
    await prisma.aiReviewerSwitch.deleteMany();
    try {
      expect((await call("/admin/ai/switch", "other", { state: "admins" })).statusCode).toBe(403);
      expect((await call("/admin/ai/switch", "admin", { state: "everyone" })).statusCode).toBe(400);
      const res = await call("/admin/ai/switch", "admin", { state: "admins" });
      expect(res.statusCode).toBe(200);
      expect(res.json().switch).toMatchObject({ state: "admins", updatedBy: ADMIN_WALLET });
      expect((await call("/admin/ai", "admin")).json().switch.state).toBe("admins");
    } finally {
      await prisma.aiReviewerSwitch.deleteMany();
    }
  });
});
