import {
  prisma,
  createLogger,
  BEHAVIOUR_TYPES,
  type BehaviourType,
  type WebBookEntry,
} from "@trenchscanner/core";

const logger = createLogger("web-book");

/**
 * The scanner's copy of the wallet webs and behaviour types (WalletWeb and WalletBehaviour, rebuilt
 * hourly by the trainer's walletWebJob.ts), for the recorded-only buyer mix at each decision (core's
 * buyerMixReading). Re-read in the background, as cohortBook.ts does; a cycle never waits on it, and
 * reads nothing until the first load lands (unknown, not "no webs").
 *
 * A due reload first reads the "wallet-webs" heartbeat row and keeps the copy when the rebuild has
 * not run since (walletRiskBook.ts, performance audit 2026-10-19 F7): about 110 k typed wallets and
 * 25 k web wallets, read again only when they change. The copy keeps a type as a one-byte code, and
 * one entry per web shared by its members, so it stays near 15 MB (the scanner's memory, 2026-12-03).
 */
const RELOAD_MS = 10 * 60_000;
const FULL_RELOAD_MS = 60 * 60_000;

interface WebInfo {
  webId: string;
  creatorTied: boolean;
}

let types: Map<string, number> = new Map();
let webs: Map<string, WebInfo> = new Map();
let followers: Set<string> = new Set();
let loaded = false;
let loadedAt = 0;
let fullLoadAt = 0;
let heartbeatSeenAt: number | null = null;
let loading: Promise<void> | null = null;

const TYPE_CODE = new Map<string, number>(BEHAVIOUR_TYPES.map((t, i) => [t, i]));

/** Starts a reload when the copy is due; never throws, never waits. */
export function refreshWebBook(now = Date.now()): void {
  if (loading || now - loadedAt < RELOAD_MS) return;
  loading = prisma.systemHeartbeat
    .findUnique({ where: { job: "wallet-webs" }, select: { updatedAt: true } })
    .then((row) => {
      const seen = row?.updatedAt.getTime() ?? null;
      const unchanged =
        loaded && seen !== null && seen === heartbeatSeenAt && now - fullLoadAt < FULL_RELOAD_MS;
      if (unchanged) {
        loadedAt = Date.now();
        return;
      }
      return loadWebBook(seen);
    })
    .catch((err: unknown) => {
      loadedAt = Date.now();
      logger.warn("web book load failed", { error: String(err) });
    })
    .finally(() => (loading = null));
}

async function loadWebBook(heartbeat: number | null): Promise<void> {
  const [webRows, typeRows] = await Promise.all([
    prisma.walletWeb.findMany({ select: { wallet: true, webId: true, creatorTied: true } }),
    prisma.walletBehaviour.findMany({ select: { wallet: true, type: true } }),
  ]);
  const nextTypes = new Map<string, number>();
  for (const r of typeRows) {
    const code = TYPE_CODE.get(r.type);
    if (code !== undefined) nextTypes.set(r.wallet, code);
  }
  const shared = new Map<string, WebInfo>();
  const nextWebs = new Map<string, WebInfo>();
  const nextFollowers = new Set<string>();
  for (const r of webRows) {
    if (r.webId === null) {
      nextFollowers.add(r.wallet);
      continue;
    }
    let info = shared.get(r.webId);
    if (!info) shared.set(r.webId, (info = { webId: r.webId, creatorTied: r.creatorTied }));
    nextWebs.set(r.wallet, info);
  }
  types = nextTypes;
  webs = nextWebs;
  followers = nextFollowers;
  loaded = true;
  loadedAt = Date.now();
  fullLoadAt = loadedAt;
  heartbeatSeenAt = heartbeat;
}

/** The lookup, or undefined before the first load (unknown). An empty book after a load is known. */
export function webBookLookup(): ((wallet: string) => WebBookEntry | undefined) | undefined {
  if (!loaded) return undefined;
  const t = types;
  const w = webs;
  const f = followers;
  return (wallet) => {
    const web = w.get(wallet);
    const code = t.get(wallet);
    const follower = f.has(wallet);
    if (!web && code === undefined && !follower) return undefined;
    return {
      ...(web ? { webId: web.webId, creatorTied: web.creatorTied } : {}),
      ...(follower ? { follower: true } : {}),
      ...(code !== undefined ? { type: BEHAVIOUR_TYPES[code] as BehaviourType } : {}),
    };
  };
}

/** Test hook. */
export function resetWebBook(): void {
  types = new Map();
  webs = new Map();
  followers = new Set();
  loaded = false;
  loadedAt = 0;
  fullLoadAt = 0;
  heartbeatSeenAt = null;
  loading = null;
}

/** Test hook: waits for a reload in flight. */
export async function webBookSettled(): Promise<void> {
  await loading;
}
