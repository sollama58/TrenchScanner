// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { describe, expect, it } from "vitest";
import type { JobRunRow } from "@trenchscanner/core";
import { findRunHistoryProblems } from "./runHistoryWatch.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 29, 4, 20);

/** A job's runs, newest first, one a day. */
const runs = (job: string, list: { error?: string; counts?: Record<string, unknown> }[]): JobRunRow[] =>
  list.map((r, i) => ({
    job,
    finishedAt: new Date(NOW - i * DAY),
    success: true,
    error: r.error ?? null,
    counts: r.counts ?? null,
  }));

describe("run history watch (logging review 2026-11-29)", () => {
  it("tells a job that had errors run after run, as one streak", () => {
    const cleanup = runs("cleanup", [
      { error: "cleanup: 1 stage(s) failed: candles" },
      { error: "cleanup: 1 stage(s) failed: candles" },
      {},
    ]);
    expect(findRunHistoryProblems(new Map([["cleanup", cleanup]]))).toEqual([
      {
        key: "repeat:cleanup",
        text: "Job cleanup: 2 runs in a row had errors, since 11-28 04:20 UTC: cleanup: 1 stage(s) failed: candles",
        trainer: true,
      },
    ]);
    // One failed run is the failure notice's alone; a scanner job's streak goes under its heading.
    expect(findRunHistoryProblems(new Map([["cleanup", cleanup.slice(1)]]))).toEqual([]);
    const kol = runs("kol-wallets", [{ error: "429" }, { error: "429" }]);
    expect(findRunHistoryProblems(new Map([["kol-wallets", kol]]))[0]).toMatchObject({
      key: "repeat:kol-wallets",
      text: expect.stringContaining("all 2 recorded runs"),
      side: true,
    });
  });

  it("tells a count that fell to 0 where it never is, and keeps it told while it stays 0", () => {
    const usual = Array.from({ length: 5 }, (_, i) => ({
      counts: { deletedCandleChunks: 1_000 + i, deletedNonces: 1 },
    }));
    const once = runs("cleanup", [{ counts: { deletedCandleChunks: 0, deletedNonces: 0 } }, ...usual]);
    expect(findRunHistoryProblems(new Map([["cleanup", once]]))).toEqual([
      {
        key: "zero:cleanup:deletedCandleChunks",
        text: "Job cleanup: deletedCandleChunks was 0 on its last run, against 1,002 at the median of the 5 before",
        trainer: true,
      },
    ]);
    const twice = runs("cleanup", [
      { counts: { deletedCandleChunks: 0 } },
      { counts: { deletedCandleChunks: 0 } },
      ...usual,
    ]);
    expect(findRunHistoryProblems(new Map([["cleanup", twice]]))[0]!.text).toContain("on its last 2 runs");
  });

  it("leaves alone a count that is often 0, a short history, and counts whose 0 is good news", () => {
    const sometimes = runs("cleanup", [
      { counts: { deletedTokens: 0 } },
      ...[10, 0, 12, 9, 11].map((n) => ({ counts: { deletedTokens: n } })),
    ]);
    expect(findRunHistoryProblems(new Map([["cleanup", sometimes]]))).toEqual([]);
    const short = runs("cleanup", [{ counts: { deletedTokens: 0 } }, { counts: { deletedTokens: 50 } }]);
    expect(findRunHistoryProblems(new Map([["cleanup", short]]))).toEqual([]);
    const good = runs("cleanup", [
      { counts: { failedRows: 0, skippedStages: 0, reindexMs: 0 } },
      ...Array.from({ length: 5 }, () => ({ counts: { failedRows: 9, skippedStages: 9, reindexMs: 900 } })),
    ]);
    expect(findRunHistoryProblems(new Map([["cleanup", good]]))).toEqual([]);
  });
});
