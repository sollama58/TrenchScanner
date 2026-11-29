import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MintExtensionsResult } from "@trenchscanner/core";
import { resetMintExtensions, resolveMintExtensions } from "./mintExtensions.js";

const helius = (answers: Record<string, MintExtensionsResult>) => ({
  getMintExtensionsBatch: vi.fn(
    async (mints: string[]) =>
      new Map(mints.map((m) => [m, answers[m] ?? ({ status: "failed" } as MintExtensionsResult)])),
  ),
});

describe("resolveMintExtensions", () => {
  beforeEach(() => resetMintExtensions());

  it("reads each mint once and keeps the answer: a mint's extensions never change", async () => {
    const h = helius({
      a: { status: "found", extensions: ["permanentDelegate"] },
      b: { status: "found", extensions: [] },
    });
    const first = await resolveMintExtensions(["a", "b"], h);
    expect(first.get("a")).toEqual(["permanentDelegate"]);
    expect(first.get("b")).toEqual([]);
    const again = await resolveMintExtensions(["a", "b"], h);
    expect(again.size).toBe(2);
    expect(h.getMintExtensionsBatch).toHaveBeenCalledTimes(1);
  });

  it("asks the backups for what Helius could not answer, and leaves out what nobody read", async () => {
    const h = helius({ pending: { status: "failed", mintPending: true } });
    const backup = {
      extensions: vi.fn(
        async (mints: readonly string[]) =>
          new Map(mints.filter((m) => m === "x").map((m) => [m, ["transferHook"]])),
      ),
    };
    const result = await resolveMintExtensions(["x", "y", "pending"], h, backup);
    expect(result.get("x")).toEqual(["transferHook"]);
    expect(result.has("y")).toBe(false);
    expect(result.has("pending")).toBe(false);
    // A mint the RPC doesn't see yet is not asked of the backups: they lag the same way.
    expect(backup.extensions).toHaveBeenCalledWith(["x", "y"]);
  });

  it("backs off a failed mint instead of asking Helius every cycle, and survives a throwing read", async () => {
    const h = { getMintExtensionsBatch: vi.fn(async () => Promise.reject(new Error("boom"))) };
    const now = Date.now();
    expect((await resolveMintExtensions(["a"], h, undefined, now)).size).toBe(0);
    await resolveMintExtensions(["a"], h, undefined, now + 1_000);
    expect(h.getMintExtensionsBatch).toHaveBeenCalledTimes(1);
  });
});
