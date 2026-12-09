// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@trenchscanner/core";
import { POST_BOND_FLIP_HOLD_MS, inPostBondFlipHold } from "./postBondHold.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);

const TAG = `post-bond-hold-test-${Date.now()}`;
const BOND = new Date("2026-12-09T16:30:52Z");
const at = (secFromBond: number) => new Date(BOND.getTime() + secFromBond * 1_000);

/** A token with snapshots at the given seconds from the bond, each passing the screen or not. */
async function seed(label: string, looks: [number, boolean][]): Promise<string> {
  const token = await prisma.token.create({ data: { mintAddress: `${TAG}-${label}` } });
  for (const [sec, passed] of looks)
    await prisma.tokenSnapshot.create({
      data: {
        tokenId: token.id,
        takenAt: at(sec),
        priceUsd: 1e-5,
        marketCapUsd: 10_000,
        rugScreenPassed: passed,
      },
    });
  return token.id;
}

describe.skipIf(!dbAvailable)("post-bond flip hold", () => {
  afterAll(async () => {
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
  });

  it("holds a coin that failed before the bond until a few minutes past its first pass after it", async () => {
    // Patchup, 2026-12-09: failed at 16:30:33, bonded 16:30:52, passed 16:32:13.
    const id = await seed("flip", [
      [-19, false],
      [81, true],
    ]);
    expect(await inPostBondFlipHold(id, BOND, at(81))).toBe(true);
    expect(await inPostBondFlipHold(id, BOND, at(81 + POST_BOND_FLIP_HOLD_MS / 1_000 - 1))).toBe(true);
    expect(await inPostBondFlipHold(id, BOND, at(81 + POST_BOND_FLIP_HOLD_MS / 1_000))).toBe(false);
  });

  it("holds the first passing look after the bond before it is stored", async () => {
    const id = await seed("unstored", [[-30, false]]);
    expect(await inPostBondFlipHold(id, BOND, at(60))).toBe(true);
  });

  it("never holds a coin that passed before the bond, was never seen before it, or is still on the curve", async () => {
    const passed = await seed("passed", [
      [-60, false],
      [-20, true],
      [30, true],
    ]);
    expect(await inPostBondFlipHold(passed, BOND, at(30))).toBe(false);
    const late = await seed("late", [[30, true]]);
    expect(await inPostBondFlipHold(late, BOND, at(30))).toBe(false);
    const curve = await seed("curve", [[-30, false]]);
    expect(await inPostBondFlipHold(curve, undefined, at(30))).toBe(false);
  });

  it("lets go of a coin that bonded over an hour ago", async () => {
    const id = await seed("old", [[-30, false]]);
    expect(await inPostBondFlipHold(id, BOND, at(3_601))).toBe(false);
  });
});
