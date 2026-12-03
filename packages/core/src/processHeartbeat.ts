import { hostname } from "node:os";
import { prisma } from "./db.js";
import { createLogger } from "./logger.js";
import { eventLoopReport, memoryMb } from "./eventLoopWatch.js";

const logger = createLogger("process-heartbeat");

/** How often each process writes its row. */
export const PROCESS_HEARTBEAT_MS = 60_000;
/** A row older than this is a process that has stopped (or a deploy's previous instance). */
export const PROCESS_STALE_MS = 3 * PROCESS_HEARTBEAT_MS;
/** Rows not written for this long are deleted by whichever process writes next. */
const PROCESS_ROW_RETENTION_MS = 86_400_000;

/**
 * The row key: the process name and the host, so two instances of one service (a deploy's
 * overlap, or a scaled api) each keep their own row instead of overwriting one.
 */
export function processKey(name: string, host = hostname()): string {
  return `${name}@${host}`.slice(0, 120);
}

/**
 * Writes this process's memory and event-loop stalls every minute (diagnostics API, 2026-12-03:
 * worker memory could only be read from Render's own graphs, so a cloud session diagnosing a
 * crash loop had no way to see the climb). Never throws; a failed write is logged and the next
 * tick tries again. Returns the stop function.
 */
export function startProcessHeartbeat(opts: { name: string; role: string; intervalMs?: number }): () => void {
  const process_ = processKey(opts.name);
  const startedAt = new Date();
  let peakRssMb = 0;
  const write = async () => {
    const mem = memoryMb();
    const loop = eventLoopReport();
    const rssMb = mem.rssMb ?? 0;
    peakRssMb = Math.max(peakRssMb, rssMb);
    const now = new Date();
    const row = {
      role: opts.role,
      startedAt,
      updatedAt: now,
      rssMb,
      heapUsedMb: mem.heapUsedMb ?? 0,
      heapTotalMb: mem.heapTotalMb ?? 0,
      externalMb: mem.externalMb ?? 0,
      peakRssMb,
      loopStalls: loop.stalls,
      worstStallMs: loop.worst?.blockedMs ?? null,
    };
    await prisma.processHeartbeat.upsert({
      where: { process: process_ },
      create: { process: process_, ...row },
      update: row,
    });
    await prisma.processHeartbeat.deleteMany({
      where: { updatedAt: { lt: new Date(now.getTime() - PROCESS_ROW_RETENTION_MS) } },
    });
  };
  const tick = () => {
    void write().catch((err: unknown) =>
      logger.warn("process heartbeat not written", { error: String(err) }),
    );
  };
  tick();
  const timer = setInterval(tick, opts.intervalMs ?? PROCESS_HEARTBEAT_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

export interface ProcessReportRow {
  process: string;
  role: string;
  startedAt: Date;
  updatedAt: Date;
  uptimeMinutes: number;
  rssMb: number;
  heapUsedMb: number;
  heapTotalMb: number;
  externalMb: number;
  peakRssMb: number;
  loopStalls: number;
  worstStallMs: number | null;
  /** No write for PROCESS_STALE_MS: the process stopped, or it is a replaced instance. */
  stale: boolean;
}

/** Every process row, newest write first, with its staleness. */
export async function readProcessHeartbeats(now = Date.now()): Promise<ProcessReportRow[]> {
  const rows = await prisma.processHeartbeat.findMany({ orderBy: { updatedAt: "desc" } });
  return rows.map((r) => ({
    ...r,
    uptimeMinutes: Math.round((r.updatedAt.getTime() - r.startedAt.getTime()) / 60_000),
    stale: now - r.updatedAt.getTime() > PROCESS_STALE_MS,
  }));
}
