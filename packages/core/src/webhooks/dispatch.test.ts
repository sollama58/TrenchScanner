import { createHmac } from "node:crypto";
import { createServer, request as httpRequest, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadEnv } from "../config/env.js";
import { prisma } from "../db.js";
import type { ContestantSpec } from "../curation/contestants.js";
import {
  newWebhookSecret,
  runWebhookDispatch,
  signWebhook,
  webhookExchange,
  webhookUrlProblem,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_RETRY_DELAYS_MS,
  WEBHOOK_MAX_FAILURES,
  type WebhookSendResult,
} from "./dispatch.js";
import { MAX_ALERT_AGE_MS } from "../telegram/dispatch.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `webhook-test-${Date.now()}`;

describe("webhookUrlProblem", () => {
  it("takes https on 443 to a public host only", () => {
    expect(webhookUrlProblem("https://hooks.example.com/ts")).toBeNull();
    expect(webhookUrlProblem("https://hooks.example.com:443/ts")).toBeNull();
    expect(webhookUrlProblem("https://8.8.8.8/ts")).toBeNull();
    for (const bad of [
      "http://hooks.example.com/ts",
      "https://hooks.example.com:8443/ts",
      "https://user:pw@hooks.example.com/ts",
      "https://localhost/ts",
      "https://metadata.internal/ts",
      "https://printer.local/ts",
      "https://127.0.0.1/ts",
      "https://169.254.169.254/latest",
      "https://10.0.0.5/ts",
      "https://[::1]/ts",
      "https://[fd00::1]/ts",
      "not a url",
    ]) {
      expect(webhookUrlProblem(bad), bad).not.toBeNull();
    }
  });
});

describe("webhookExchange", () => {
  // A receiver outside our control (program audit 2026-11-28, AP-1): each case is one that hung
  // or drained the old sender, against a local server playing the receiver.
  let server: Server;
  let behave: (res: ServerResponse) => void = () => {};
  const timers: NodeJS.Timeout[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      req.resume();
      behave(res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });
  afterAll(async () => {
    for (const t of timers) clearInterval(t);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const send = (deadlineMs: number) =>
    webhookExchange(
      httpRequest,
      new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`),
      { "content-type": "application/json" },
      "{}",
      deadlineMs,
    );
  const trickle = (res: ServerResponse) => timers.push(setInterval(() => res.write("."), 20));

  it("takes a 2xx status as the answer without waiting for a body that never ends", async () => {
    behave = (res) => {
      res.writeHead(200);
      trickle(res);
    };
    const started = Date.now();
    expect(await send(2_000)).toEqual({ status: 200, error: null });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("gives up at the deadline on a refusal that trickles its body, keeping the status", async () => {
    behave = (res) => {
      res.writeHead(503);
      trickle(res);
    };
    const started = Date.now();
    const result = await send(300);
    expect(result.status).toBe(503);
    expect(result.error).toMatch(/^HTTP 503: \.+$/);
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it("gives up at the deadline on a receiver that accepts the connection and says nothing", async () => {
    behave = () => {};
    const started = Date.now();
    expect(await send(300)).toEqual({ status: null, error: "no answer in 300ms" });
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it("stops reading a refusal's body at the cap", async () => {
    let written = 0;
    behave = (res) => {
      res.writeHead(500);
      const chunk = "x".repeat(64 * 1024);
      const more = () => {
        while (written < 512 * 1024 * 1024 && res.write(chunk)) written += chunk.length;
        if (!res.destroyed) res.once("drain", more);
      };
      more();
    };
    const result = await send(5_000);
    expect(result).toEqual({ status: 500, error: `HTTP 500: ${"x".repeat(200)}` });
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The receiver could not push its body through: the response was dropped at the cap.
    expect(written).toBeLessThan(64 * 1024 * 1024);
  });

  it("reports a short refusal whole", async () => {
    behave = (res) => {
      res.writeHead(410);
      res.end("gone");
    };
    expect(await send(2_000)).toEqual({ status: 410, error: "HTTP 410: gone" });
  });
});

describe("signWebhook", () => {
  it("is HMAC-SHA256 over '<t>.<body>' that a receiver can check", () => {
    const secret = newWebhookSecret();
    expect(secret).toMatch(/^whsec_[0-9a-f]{64}$/);
    const header = signWebhook(secret, 1_800_000_000, '{"a":1}');
    const [t, v1] = header.split(",").map((p) => p.split("=")[1]);
    expect(t).toBe("1800000000");
    expect(v1).toBe(createHmac("sha256", secret).update('1800000000.{"a":1}').digest("hex"));
  });
});

const spec = (id: string): ContestantSpec =>
  ({ id, name: id, description: "", role: "rules" }) as ContestantSpec;
// Its own model ids, so other suites' calls in the same window never reach this webhook.
const state = {
  roster: [spec("wh-rules"), spec("wh-trees")],
  defaultModel: "wh-rules",
  defaultModels: ["wh-rules"],
  bestModel: null,
};
const env = loadEnv();

type Sent = { url: string; headers: Record<string, string>; body: string };

describe.skipIf(!dbAvailable)("runWebhookDispatch", () => {
  let tokenId = "";
  let webhookId = "";
  const secret = newWebhookSecret();
  const partner = `${TAG}-p`.slice(0, 32);

  beforeAll(async () => {
    tokenId = (
      await prisma.token.create({ data: { mintAddress: `${TAG}-mint`, symbol: "TST", name: "Test" } })
    ).id;
  });
  afterAll(async () => {
    await prisma.partnerWebhook.deleteMany({ where: { partner } });
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
    await prisma.user.deleteMany({ where: { walletAddress: { startsWith: TAG } } });
  });
  beforeEach(async () => {
    await prisma.partnerWebhook.deleteMany({ where: { partner } });
    await prisma.curatedAlert.deleteMany({ where: { tokenId } });
    webhookId = (
      await prisma.partnerWebhook.create({
        data: {
          partner,
          url: "https://hooks.example.com/ts",
          secret,
          // Empty would follow the live default feed; the test's state names it instead.
          models: [],
          sentThrough: new Date(Date.now() - 60_000),
        },
      })
    ).id;
  });

  const call = (model: string, ageMs = 30_000) =>
    prisma.curatedAlert.create({
      data: {
        tokenId,
        source: "test",
        confidence: 80,
        anchorPriceUsd: 0.001,
        anchorMcapUsd: 50_000,
        model,
        modelName: model,
        createdAt: new Date(Date.now() - ageMs),
      },
    });

  const run = (
    results: WebhookSendResult[] = [],
    now = Date.now,
    paid?: (wallet: string) => Promise<boolean>,
  ) => {
    const sent: Sent[] = [];
    const summary = runWebhookDispatch(env, {
      send: async (url, headers, body) => {
        sent.push({ url, headers, body });
        return results.shift() ?? { status: 200, error: null };
      },
      now,
      oldestOpenTransaction: async () => null,
      feedModelState: async () => state,
      ...(paid ? { hasPaidAccess: paid } : {}),
    });
    return summary.then((s) => ({
      summary: s,
      sent: sent.filter((x) => x.url.includes("hooks.example.com")),
    }));
  };

  it("quotes the rate the card shows, not the call's own band", async () => {
    const c = await call("wh-rules");
    await prisma.curatedAlert.update({ where: { id: c.id }, data: { calibratedPct: 35.9, shownPct: 22 } });
    const { sent, summary } = await run();
    expect(summary.delivered).toBe(1);
    const data = (JSON.parse(sent[0]!.body) as { data: { calibratedPct: number | null } }).data;
    expect(data.calibratedPct).toBe(22);
  });

  it("sends the default feed's calls once, signed", async () => {
    const mine = await call("wh-rules");
    await call("wh-trees");
    const first = await run();
    expect(first.sent).toHaveLength(1);
    const { headers, body } = first.sent[0]!;
    const parsed = JSON.parse(body) as { event: string; data: { alertId: string; token: { mint: string } } };
    expect(parsed.event).toBe("alert.created");
    expect(parsed.data.alertId).toBe(mine.id);
    expect(parsed.data.token.mint).toBe(`${TAG}-mint`);
    const [t] = headers["x-trenchscanner-signature"]!.split(",");
    expect(headers["x-trenchscanner-signature"]).toBe(signWebhook(secret, Number(t!.slice(2)), body));
    expect(headers["x-trenchscanner-event"]).toBe("alert.created");

    const again = await run();
    expect(again.sent).toHaveLength(0);
    const hook = await prisma.partnerWebhook.findUniqueOrThrow({ where: { id: webhookId } });
    expect(hook.lastDeliveryAt).not.toBeNull();
  });

  it("takes the models it lists instead of the default feed", async () => {
    await prisma.partnerWebhook.update({ where: { id: webhookId }, data: { models: ["wh-trees"] } });
    await call("wh-rules");
    const trees = await call("wh-trees");
    const { sent } = await run();
    expect(sent.map((s) => (JSON.parse(s.body) as { data: { alertId: string } }).data.alertId)).toEqual([
      trees.id,
    ]);
  });

  it("retries a failed send after its backoff, then gives up", async () => {
    await call("wh-rules");
    // A second ahead: the queued row's nextAttemptAt is the database's now(), a moment after this.
    let clock = Date.now() + 1_000;
    const now = () => clock;
    const first = await run([{ status: 500, error: "HTTP 500" }], now);
    expect(first.sent).toHaveLength(1);
    expect(first.summary.retrying).toBe(1);
    // Not due yet.
    expect((await run([], now)).sent).toHaveLength(0);
    clock += 11_000;
    const second = await run([{ status: 200, error: null }], now);
    expect(second.sent).toHaveLength(1);
    const [d] = await prisma.partnerWebhookDelivery.findMany({ where: { webhookId } });
    expect(d).toMatchObject({ status: "delivered", attempts: 2, lastStatus: 200 });
    expect(WEBHOOK_MAX_ATTEMPTS).toBeGreaterThan(2);
  });

  it("promises no attempt that would fall after the alert's news window (audit 2026-11-28, TG-9)", () => {
    // The last attempt goes out this long after the first; later than MAX_ALERT_AGE_MS it is
    // failed as expired instead, so the count told to partners must not include it.
    const lastAttemptAfterMs = WEBHOOK_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);
    expect(lastAttemptAfterMs).toBeLessThan(MAX_ALERT_AGE_MS);
    expect(WEBHOOK_MAX_ATTEMPTS).toBe(WEBHOOK_RETRY_DELAYS_MS.length + 1);
  });

  it("fails an alert past the news window rather than send it late", async () => {
    await call("wh-rules");
    await run([{ status: 503, error: "HTTP 503" }]);
    const later = Date.now() + 20 * 60_000;
    const { sent, summary } = await run([], () => later);
    expect(sent).toHaveLength(0);
    expect(summary.failed).toBe(1);
    const [d] = await prisma.partnerWebhookDelivery.findMany({ where: { webhookId } });
    expect(d?.status).toBe("failed");
  });

  it("pauses on a 410, and after too many failures in a row", async () => {
    await call("wh-rules");
    const gone = await run([{ status: 410, error: "HTTP 410" }]);
    expect(gone.summary.paused).toBe(1);
    expect(await prisma.partnerWebhook.findUniqueOrThrow({ where: { id: webhookId } })).toMatchObject({
      enabled: false,
      pausedReason: "gone",
    });

    await prisma.partnerWebhook.update({
      where: { id: webhookId },
      data: { enabled: true, pausedReason: null, consecutiveFailures: WEBHOOK_MAX_FAILURES - 1 },
    });
    await prisma.partnerWebhookDelivery.updateMany({
      where: { webhookId },
      data: { nextAttemptAt: new Date(0) },
    });
    await run([{ status: 500, error: "HTTP 500" }]);
    expect(await prisma.partnerWebhook.findUniqueOrThrow({ where: { id: webhookId } })).toMatchObject({
      enabled: false,
      pausedReason: "failing",
    });
  });

  it("checks a subscriber's own webhook for paid access, pausing it when lapsed", async () => {
    const user = await prisma.user.create({ data: { walletAddress: `${TAG}-owner` } });
    await prisma.partnerWebhook.update({ where: { id: webhookId }, data: { userId: user.id } });
    const asked: string[] = [];
    const paid = (ok: boolean) => async (wallet: string) => {
      asked.push(wallet);
      return ok;
    };
    // Nothing to queue: no access check at all.
    await run([], Date.now, paid(false));
    expect(asked).toEqual([]);

    await prisma.partnerWebhook.update({
      where: { id: webhookId },
      data: { sentThrough: new Date(Date.now() - 60_000) },
    });
    await call("wh-rules");
    const lapsed = await run([], Date.now, paid(false));
    expect(asked).toEqual([`${TAG}-owner`]);
    expect(lapsed.sent).toHaveLength(0);
    expect(lapsed.summary.paused).toBeGreaterThanOrEqual(1);
    const hook = await prisma.partnerWebhook.findUniqueOrThrow({ where: { id: webhookId } });
    expect(hook).toMatchObject({ enabled: false, pausedReason: "no_access" });

    // Renewed and turned back on (the route resets the cursor): the next call is sent.
    await prisma.partnerWebhook.update({
      where: { id: webhookId },
      data: { enabled: true, pausedReason: null, sentThrough: new Date(Date.now() - 60_000) },
    });
    await prisma.curatedAlert.deleteMany({ where: { tokenId } });
    await call("wh-rules");
    const renewed = await run([], Date.now, paid(true));
    expect(renewed.sent).toHaveLength(1);
  });

  it("sends a queued ping", async () => {
    await prisma.partnerWebhookDelivery.create({
      data: { webhookId, event: "ping", payload: { message: "hi" } },
    });
    const { sent } = await run();
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!.body)).toMatchObject({ event: "ping", data: { message: "hi" } });
  });
});
