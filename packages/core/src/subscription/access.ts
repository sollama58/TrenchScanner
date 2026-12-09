import { AccessSource, Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { SUBSCRIPTION_DAYS } from "./constants.js";
import type { BurnCredit } from "./parseBurn.js";
import { freeAccessUntil, freeAccessWallets } from "./freeAccess.js";

export interface AccessState {
  hasAccess: boolean;
  /** Null for admins and indefinite whitelist entries - access that doesn't run out. */
  expiresAt: Date | null;
  /** free_access: enrolled in the Free Access period that is on (see freeAccess.ts). */
  reason: "admin" | "whitelist" | "subscription" | "free_access" | "none";
}

/**
 * Paid access, which the developer APIs (Model Alert keys, the MCP server, a subscriber's own
 * webhook) require: an admin wallet, a live whitelist entry or a live subscription. free_access
 * passes the dashboard paywall and is deliberately not enough; `none` is not either.
 */
export function isPaidAccess(access: AccessState): boolean {
  return access.reason === "admin" || access.reason === "whitelist" || access.reason === "subscription";
}

/**
 * The one place that answers "may this wallet use Trenches".
 *
 * Every gate calls this rather than assembling its own version from the same tables. Three
 * different call sites each deciding what counts as access is three chances for them to disagree,
 * and the one that disagrees generously is a paywall with a hole in it.
 */
export async function resolveAccess(
  walletAddress: string,
  admins: ReadonlySet<string>,
): Promise<AccessState> {
  if (admins.has(walletAddress)) return decideAccess(walletAddress, admins, null, null);

  // Independent lookups, so they share one round trip instead of queueing: this runs in front
  // of every gated request.
  const now = new Date();
  const [whitelisted, user, freeUntil] = await Promise.all([
    prisma.whitelist.findUnique({ where: { walletAddress }, select: { expiresAt: true } }),
    prisma.user.findUnique({
      where: { walletAddress },
      select: { subscription: { select: { expiresAt: true } } },
    }),
    freeAccessUntil(walletAddress, now),
  ]);
  return decideAccess(
    walletAddress,
    admins,
    whitelisted,
    user?.subscription?.expiresAt ?? null,
    now,
    freeUntil,
  );
}

/**
 * The decision half of resolveAccess, for a caller that has already read the two rows - the API's
 * auth hook reads them in the same statement as the session check, so the paywall costs no round
 * trip of its own. Kept here, beside resolveAccess, so there is still exactly one definition of
 * what counts as access.
 *
 * `whitelisted` is the wallet's Whitelist row (null when it has none); `subscriptionExpiresAt` is
 * the expiry on the subscription of the user who owns this wallet; `freeAccessUntil` is when the
 * wallet's free access ends (freeAccessUntil in freeAccess.ts), null when it has none.
 *
 * A live subscription answers before free access, so a free user who subscribes sees their paid
 * expiry (and the burn panel stacks on it) rather than the free period's.
 */
export function decideAccess(
  walletAddress: string,
  admins: ReadonlySet<string>,
  whitelisted: { expiresAt: Date | null } | null,
  subscriptionExpiresAt: Date | null,
  now: Date = new Date(),
  freeAccessUntil: Date | null = null,
): AccessState {
  if (admins.has(walletAddress)) {
    return { hasAccess: true, expiresAt: null, reason: "admin" };
  }
  if (whitelisted && (whitelisted.expiresAt === null || whitelisted.expiresAt > now)) {
    return { hasAccess: true, expiresAt: whitelisted.expiresAt, reason: "whitelist" };
  }
  const expiresAt = subscriptionExpiresAt;
  if (expiresAt !== null && expiresAt > now) {
    return { hasAccess: true, expiresAt, reason: "subscription" };
  }
  if (freeAccessUntil !== null && freeAccessUntil > now) {
    return { hasAccess: true, expiresAt: freeAccessUntil, reason: "free_access" };
  }
  return { hasAccess: false, expiresAt, reason: "none" };
}

/**
 * The active filters whose owner has access right now (admin, live whitelist entry or live
 * subscription) - what the scan and the fast lane match against.
 *
 * Every first sign-in seeds an active starter filter, and accounts cost nothing to make (a fresh
 * keypair), but only an account with access can read matches or receive alerts. Matching every
 * active filter let throwaway accounts grow each scan's work, and the Match rows and notifies it
 * writes, without limit - while a popular token's one match transaction, holding every user's
 * rows, ran into its timeout and took paying users' alerts down with it. A filter whose owner's
 * access lapses simply stops matching until it is renewed.
 *
 * The same rule as decideAccess, as one query: whitelist entries and free-access wallets are few,
 * so they are read first and folded into the owner condition.
 */
export async function loadEntitledActiveFilters(admins: ReadonlySet<string>, now: Date = new Date()) {
  const [whitelisted, free] = await Promise.all([
    prisma.whitelist.findMany({
      where: { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      select: { walletAddress: true },
    }),
    freeAccessWallets(now),
  ]);
  const wallets = [...admins, ...whitelisted.map((w) => w.walletAddress), ...free];
  return prisma.userFilter.findMany({
    where: {
      isActive: true,
      user: {
        OR: [
          ...(wallets.length > 0 ? [{ walletAddress: { in: wallets } }] : []),
          { subscription: { expiresAt: { gt: now } } },
        ],
      },
    },
  });
}

/**
 * Extend a user's access by `months`, from whichever is later: now, or their current expiry.
 *
 * Renewing early therefore stacks rather than discarding the remainder - the alternative punishes
 * exactly the people who pay before they have to.
 */
export function extendedExpiry(current: Date | null, months: number, now: Date = new Date()): Date {
  const base = current !== null && current > now ? current : now;
  return new Date(base.getTime() + months * SUBSCRIPTION_DAYS * 24 * 60 * 60 * 1000);
}

export type CreditOutcome =
  /** Burn recorded and access extended. */
  | { status: "credited"; expiresAt: Date; months: number }
  /** Burn recorded, but no user has signed in with that wallet yet - held until they do. */
  | { status: "held" }
  /** This signature was already in the ledger. Nothing changed; the caller's retry is a no-op. */
  | { status: "already_credited" };

/**
 * Record a burn and turn it into subscription time, exactly once.
 *
 * Expiry is anchored to NOW, not to the burn's block time - which matters for the
 * disaster-recovery path. Rebuilding a lost ledger by rescanning the chain replays old burns
 * through this same function, and each replays as a fresh grant from the moment of the rebuild.
 * That is deliberately generous: the alternative (anchoring to block time) would hand a user who
 * burned three months ago and signed in today an already-expired subscription - "you paid, and
 * you get nothing" - which is the one outcome this system is built to never produce. A rebuild
 * over-granting people who already used part of their month is the cheaper error in both
 * directions that matter: money and trust.
 *
 * Idempotency is the whole job here, because two things race by design: the user's own claim and
 * the reconciler that would have found the same burn anyway. Rather than checking-then-inserting -
 * which leaves a window where both see "not yet recorded" - this inserts first and lets the unique
 * constraint on `signature` decide the winner. The loser gets `already_credited`, which is the
 * truth, and both callers can treat it as success.
 *
 * The insert and the extension are one transaction: a crash between them would otherwise leave a
 * burn marked credited against a subscription that was never extended, and the unique constraint
 * guarantees nothing would ever retry it. That is precisely the "burned and got nothing" case this
 * feature exists to prevent.
 */
/**
 * The advisory-lock key for one burner wallet, held by creditBurn and claimHeldBurns.
 *
 * The per-user lock alone could not cover a wallet with no account yet: creditBurn found no user,
 * took no lock and recorded the burn as held, while a first sign-in created the user and ran
 * claimHeldBurns - which read before that held row committed, found nothing, and left the burn
 * held until the next sign-in. Both now take this lock first (then the user's), so whichever runs
 * second sees what the first committed. Always wallet before user, so the two never deadlock.
 */
export function burnWalletLockKey(walletAddress: string): string {
  return `burn-wallet:${walletAddress}`;
}

export async function creditBurn(
  signature: string,
  credit: BurnCredit,
  mint: string,
  discoveredBy: "claim" | "reconciler",
): Promise<CreditOutcome> {
  try {
    return await prisma.$transaction(async (tx) => {
      // Before the user lookup, so the lookup sees any account a concurrent sign-in committed.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${burnWalletLockKey(credit.burnerWallet)}))`;
      const user = await tx.user.findUnique({
        where: { walletAddress: credit.burnerWallet },
        select: { id: true },
      });
      // Same per-user lock as claimHeldBurns and the admin grant, taken before expiresAt is read:
      // two credits for one user landing together (the reconciler and a /claim, say) otherwise
      // both extend from the same old expiry and one of them is silently lost.
      if (user) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${user.id}))`;

      await tx.burnEvent.create({
        data: {
          signature,
          slot: credit.slot,
          blockTime: credit.blockTime,
          burnerWallet: credit.burnerWallet,
          mint,
          rawAmount: credit.rawAmount.toString(),
          monthsCredited: credit.months,
          userId: user?.id ?? null,
          creditedAt: user ? new Date() : null,
          discoveredBy,
        },
      });

      // No user for this wallet yet. The row stands as an uncredited debt, and claimHeldBurns()
      // settles it the moment they sign in - so burning before you have an account is safe.
      if (!user) return { status: "held" as const };

      const existing = await tx.subscription.findUnique({
        where: { userId: user.id },
        select: { expiresAt: true },
      });
      const expiresAt = extendedExpiry(existing?.expiresAt ?? null, credit.months);
      await tx.subscription.upsert({
        where: { userId: user.id },
        update: { expiresAt, source: AccessSource.BURN },
        create: { userId: user.id, expiresAt, source: AccessSource.BURN },
      });

      return { status: "credited" as const, expiresAt, months: credit.months };
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return { status: "already_credited" };
    }
    throw err;
  }
}

/**
 * Settle any burns made by this wallet before it had an account.
 *
 * Called on sign-in. Without it, burning and then signing in - a completely ordinary order of
 * events, and the one a first-time user is most likely to follow - would leave the tokens gone and
 * the ledger holding a row nobody ever looks at.
 */
export async function claimHeldBurns(userId: string, walletAddress: string): Promise<number> {
  // Everything - the read, the sum, the extension and the marking - happens inside one
  // transaction under a per-user lock.
  //
  // The API calls this from two places that run close together BY DESIGN: POST /auth/verify on
  // every sign-in, and POST /subscription/claim, which the dashboard fires immediately after
  // signing in. Reading the held rows outside the transaction let both calls see the same
  // uncredited burns and both extend the subscription by them - the same tokens paying for two
  // months. The lock is transaction-scoped, so it releases on commit or rollback with no cleanup
  // path to get wrong, and re-reading inside it means the second caller correctly finds nothing
  // left to claim.
  return prisma.$transaction(async (tx) => {
    // The wallet's lock first (see burnWalletLockKey): a burn being recorded as held for this
    // wallet right now commits before the read below, instead of slipping past it.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${burnWalletLockKey(walletAddress)}))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;

    const held = await tx.burnEvent.findMany({
      where: { burnerWallet: walletAddress, creditedAt: null },
      select: { id: true, monthsCredited: true },
    });
    if (held.length === 0) return 0;

    const months = held.reduce((sum, burn) => sum + burn.monthsCredited, 0);
    if (months === 0) return 0;

    const existing = await tx.subscription.findUnique({ where: { userId }, select: { expiresAt: true } });
    const expiresAt = extendedExpiry(existing?.expiresAt ?? null, months);
    await tx.subscription.upsert({
      where: { userId },
      update: { expiresAt, source: AccessSource.BURN },
      create: { userId, expiresAt, source: AccessSource.BURN },
    });
    // Guarded on creditedAt as well as id: belt and braces against any future caller that reaches
    // this without the lock.
    await tx.burnEvent.updateMany({
      where: { id: { in: held.map((b) => b.id) }, creditedAt: null },
      data: { userId, creditedAt: new Date() },
    });

    return months;
  });
}
