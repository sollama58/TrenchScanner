import { prisma } from "@trenchscanner/core";

/**
 * The post-bond flip hold (owner ask 2026-12-09, "Make all fixes now", from
 * notes/prebond-safety-holds-2026-12-09): a coin that failed the safety screen on its last look
 * before it bonded and passed only after is held out of every seat's calls for this long after its
 * first passing look past the bond.
 *
 * Why: such coins fail truthfully while snipers or whales hold, which is when they run on the
 * curve; the holders sell into the bond and the screen then passes a coin whose run is over. Over
 * two days (12-07..12-09) 43 coins of 5,695 did this, and the alerts fired right after the flip won
 * 2 of 24 graded (8%) against 17% for every alert. Most were flat or falling after passing. A short
 * hold lets the post-bond dump show before a seat can call it. The decision moment still banks:
 * only the call waits.
 */
export const POST_BOND_FLIP_HOLD_MS = 5 * 60_000;
/** How far back past the bond the hold looks: a coin that bonded longer ago is never held. */
const POST_BOND_LOOKBACK_MS = 60 * 60_000;

/**
 * True while `token` is in its post-bond flip hold at `now`. `graduatedAt` is when its PumpSwap
 * pool was created (ScoredToken.graduatedAt); undefined (still on the curve, or no pool known)
 * never holds. Read from the scan snapshots: the last one taken before the bond, and the first one
 * after it that passed the screen. A coin with no snapshot before the bond (first met after it) is
 * not held: nothing says it failed.
 */
export async function inPostBondFlipHold(
  tokenId: string,
  graduatedAt: Date | undefined,
  now: Date = new Date(),
): Promise<boolean> {
  if (!graduatedAt) return false;
  if (now.getTime() - graduatedAt.getTime() > POST_BOND_LOOKBACK_MS) return false;
  const [lastBefore, firstPassAfter] = await Promise.all([
    prisma.tokenSnapshot.findFirst({
      where: { tokenId, takenAt: { lt: graduatedAt } },
      orderBy: { takenAt: "desc" },
      select: { rugScreenPassed: true },
    }),
    prisma.tokenSnapshot.findFirst({
      where: { tokenId, takenAt: { gte: graduatedAt }, rugScreenPassed: true },
      orderBy: { takenAt: "asc" },
      select: { takenAt: true },
    }),
  ]);
  if (!lastBefore || lastBefore.rugScreenPassed) return false;
  // No passing look stored after the bond yet: this one is the first, so the hold starts now.
  if (!firstPassAfter) return true;
  return now.getTime() - firstPassAfter.takenAt.getTime() < POST_BOND_FLIP_HOLD_MS;
}
