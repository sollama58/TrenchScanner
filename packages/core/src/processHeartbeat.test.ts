import { describe, expect, it } from "vitest";
import { prisma } from "./db.js";
import { processKey, readProcessHeartbeats, startProcessHeartbeat } from "./processHeartbeat.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);

describe("processKey", () => {
  it("names the process and its host", () => {
    expect(processKey("worker-scanner", "srv-abc-123")).toBe("worker-scanner@srv-abc-123");
  });
});

describe.skipIf(!dbAvailable)("startProcessHeartbeat", () => {
  it("writes this process's memory at once, and prunes rows a day old", async () => {
    const name = `test-proc-${Date.now()}`;
    const old = processKey("gone", `host-${Date.now()}`);
    const longAgo = new Date(Date.now() - 2 * 86_400_000);
    await prisma.processHeartbeat.create({
      data: {
        process: old,
        role: "scanner",
        startedAt: longAgo,
        updatedAt: longAgo,
        rssMb: 1,
        heapUsedMb: 1,
        heapTotalMb: 1,
        externalMb: 1,
        peakRssMb: 1,
      },
    });
    const stop = startProcessHeartbeat({ name, role: "scanner", intervalMs: 60_000 });
    try {
      const key = processKey(name);
      await expect
        .poll(async () => prisma.processHeartbeat.findUnique({ where: { process: key } }), { timeout: 5_000 })
        .not.toBeNull();
      const row = (await readProcessHeartbeats()).find((r) => r.process === key);
      expect(row?.rssMb).toBeGreaterThan(0);
      expect(row?.peakRssMb).toBeGreaterThanOrEqual(row?.rssMb ?? 0);
      expect(row?.stale).toBe(false);
      // The prune runs after the write the poll above waits for, so it is waited for too
      // (2026-12-03: CI read the old row between the two statements and failed).
      await expect
        .poll(async () => prisma.processHeartbeat.findUnique({ where: { process: old } }), { timeout: 5_000 })
        .toBeNull();
      await prisma.processHeartbeat.delete({ where: { process: key } });
    } finally {
      stop();
    }
  });
});
