import {
  createLogger,
  EMPTY_TRADE_FLOW,
  looksLikeSolanaAddress,
  normalizeLaunchpad,
  TradeFlowBook,
  type FlowLaunch,
  type FlowTrade,
  type StreamTapePage,
  type TradeFlowFeatures,
} from "@trenchscanner/core";

const logger = createLogger("pumpportal-stream");

/**
 * A live feed of Pump.fun launches and graduations from PumpPortal's public data websocket
 * (https://pumpportal.fun/data-api/real-time). Polling the newest-mints page once a minute sees a
 * launch up to a minute late and never sees a graduation at all; this stream sees both as they
 * land on chain.
 *
 * It only BUFFERS: the scan cycle drains it (see runScanCycle), so new mints enter the watchlist
 * on the same path every other discovery source uses, and a graduation puts an already-known
 * mint back in front of the scan. Like every discovery source here it is best-effort - a dropped
 * connection reconnects with backoff, a malformed message is skipped, and nothing upstream of
 * the buffer can fail a scan.
 *
 * With trade flow on, it also follows the trades of every new launch and of every mint the scan
 * asks about (watch), into a TradeFlowBook the scan reads features from (curation/tradeFlow.ts).
 * Launches that never take off, and idle mints, are dropped and unsubscribed.
 */

export interface StreamEvent {
  kind: "create" | "migrate";
  /** Where the launch came from: PumpPortal (absent), or the chain's logs (heliusLaunchFeed.ts). */
  source?: "helius";
  mintAddress: string;
  symbol?: string;
  name?: string;
  /** A launch's metadata URI (the token's on-chain `uri`): the fallback for its description and socials. */
  metadataUri?: string;
  /** PumpPortal's `pool` ("pump", "pump-amm"), normalized (core's launchpads.ts). */
  launchpad?: string;
  /** A launch's creator: the create transaction's signer (`traderPublicKey`). */
  creator?: string;
  /** Pump.fun's Mayhem Mode flag on the create (`is_mayhem_mode`), when PumpPortal sent one. */
  isMayhemMode?: boolean;
  at: Date;
}

/** Enough to cover a burst between two scan cycles without letting a stalled scan grow it forever. */
const MAX_BUFFERED = 5_000;
/** Launches whose relayed Mayhem flag is kept (relayedMayhem): hours of launches at ~45 a minute. */
const MAX_MAYHEM_FLAGS = 20_000;
const MIN_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const HOUR_MS = 60 * 60_000;

/** The subset of a PumpPortal message this reads. Field names are PumpPortal's own. */
interface PumpPortalMessage {
  mint?: unknown;
  txType?: unknown;
  name?: unknown;
  symbol?: unknown;
  traderPublicKey?: unknown;
  solAmount?: unknown;
  tokenAmount?: unknown;
  initialBuy?: unknown;
  is_mayhem_mode?: unknown;
  newTokenBalance?: unknown;
  marketCapSol?: unknown;
  uri?: unknown;
  /** Which venue: "pump" for a Pump.fun curve, "pump-amm" for its graduation pool. */
  pool?: unknown;
  /** The transaction's signature. */
  signature?: unknown;
  /** PumpPortal's own notices (subscription acks and refusals). */
  message?: unknown;
}

/**
 * PumpPortal only streams trades to a connection made with an API key whose wallet holds at
 * least 0.02 SOL (the key goes on PUMPPORTAL_WS_URL as ?api-key=...). Without one, every
 * subscribeTokenTrade is answered with this notice and no trade ever arrives.
 */
export function isTradeSubscriptionRefusal(msg: PumpPortalMessage): boolean {
  return (
    typeof msg.message === "string" && /subscribeTokenTrade/.test(msg.message) && /api key/i.test(msg.message)
  );
}

/**
 * PumpPortal's own text that isn't data: anything with a `message` (or `errors`) and no mint, other
 * than the subscription acks it sends on every connect. A ban, timeout or outage notice lands here;
 * until 2026-12-05 they were dropped unread, so a stream that went quiet for hours left no trace of
 * why. Null for data and for the routine acks.
 */
export function pumpPortalNotice(msg: PumpPortalMessage & { errors?: unknown }): string | null {
  if (typeof msg.mint === "string") return null;
  const text =
    typeof msg.message === "string" ? msg.message : typeof msg.errors === "string" ? msg.errors : null;
  if (text === null || /^(successfully )?subscribed to /i.test(text.trim())) return null;
  return text.slice(0, 200);
}

/** A notice text is logged at most once per this long (a refused subscribe repeats it per key list). */
const NOTICE_LOG_INTERVAL_MS = HOUR_MS;

/** Subscription batches - PumpPortal takes a key list per subscribe message. */
const SUBSCRIBE_CHUNK = 100;
const FLUSH_INTERVAL_MS = 2_000;
const EVICT_INTERVAL_MS = 60_000;
/** Silence after which the connection is presumed dead - see checkIdle. */
const IDLE_TIMEOUT_MS = 90_000;
const IDLE_CHECK_INTERVAL_MS = 15_000;

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** A trade or launch for the flow book, from an already-parsed message; null for anything else. */
export function parseFlowMessage(
  msg: PumpPortalMessage,
  at: number,
): { trade: FlowTrade } | { launch: FlowLaunch } | null {
  if (typeof msg.mint !== "string" || !looksLikeSolanaAddress(msg.mint)) return null;
  const wallet = typeof msg.traderPublicKey === "string" ? msg.traderPublicKey : undefined;
  if (msg.txType === "create") {
    return {
      launch: {
        mint: msg.mint,
        creator: wallet,
        initialBuyTokens: num(msg.initialBuy),
        initialBuySol: num(msg.solAmount),
        marketCapSol: num(msg.marketCapSol),
        at,
      },
    };
  }
  if ((msg.txType === "buy" || msg.txType === "sell") && wallet) {
    const sol = num(msg.solAmount);
    if (sol === undefined || sol < 0) return null;
    return {
      trade: {
        mint: msg.mint,
        wallet,
        side: msg.txType,
        sol,
        tokenAmount: num(msg.tokenAmount),
        newTokenBalance: num(msg.newTokenBalance),
        marketCapSol: num(msg.marketCapSol),
        tx: typeof msg.signature === "string" ? msg.signature : undefined,
        venue: typeof msg.pool === "string" ? msg.pool : undefined,
        at,
      },
    };
  }
  return null;
}

/** Turns one raw websocket message into an event, or null for anything that isn't one. */
export function parsePumpPortalMessage(raw: string, at: Date = new Date()): StreamEvent | null {
  let msg: PumpPortalMessage;
  try {
    msg = JSON.parse(raw) as PumpPortalMessage;
  } catch {
    return null;
  }
  if (typeof msg !== "object" || msg === null) return null;
  if (typeof msg.mint !== "string" || !looksLikeSolanaAddress(msg.mint)) return null;
  const kind = msg.txType === "create" ? "create" : msg.txType === "migrate" ? "migrate" : null;
  if (!kind) return null;
  const launchpad = normalizeLaunchpad(msg.pool);
  return {
    kind,
    mintAddress: msg.mint,
    symbol: typeof msg.symbol === "string" ? msg.symbol.slice(0, 40) : undefined,
    name: typeof msg.name === "string" ? msg.name.slice(0, 120) : undefined,
    ...(kind === "create" && typeof msg.uri === "string" && msg.uri.length <= 500
      ? { metadataUri: msg.uri }
      : {}),
    ...(launchpad ? { launchpad } : {}),
    ...(kind === "create" &&
    typeof msg.traderPublicKey === "string" &&
    looksLikeSolanaAddress(msg.traderPublicKey)
      ? { creator: msg.traderPublicKey }
      : {}),
    ...(kind === "create" && typeof msg.is_mayhem_mode === "boolean"
      ? { isMayhemMode: msg.is_mayhem_mode }
      : {}),
    at,
  };
}

/** The constructor slice of the WebSocket global this needs - injectable for tests. */
type WebSocketCtor = new (url: string) => WebSocket;

export class PumpPortalStream {
  private readonly buffer = new Map<string, StreamEvent>();
  /** Each recent launch's relayed Mayhem flag, kept past the buffer's drain (relayedMayhem). */
  private readonly mayhemFlags = new Map<string, boolean>();
  private socket: WebSocket | null = null;
  private backoffMs = MIN_BACKOFF_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  /** Null when trade flow is off. */
  readonly book: TradeFlowBook | null;
  private pendingSubscribe = new Set<string>();
  private timers: ReturnType<typeof setInterval>[] = [];
  /** When the current socket last opened or delivered a message - see checkIdle. */
  private lastActivityAt = 0;
  /**
   * PumpPortal refused this connection's trade subscriptions (no funded API key). The book then
   * only ever sees launches, and its trade counters would read as zero buyers and zero trades -
   * a fake "dead token" the models would learn from - so only launch-derived inputs are reported.
   */
  private tradesRefused = false;
  private refusalLogged = false;
  /**
   * A trade has been delivered on the current connection. Until one has, the book's trade
   * counters describe a connection that may not be sending trades at all (before the refusal
   * notice lands, or on a key that was never funded) - zeros that would read as a dead token - so
   * only launch-derived inputs are reported. A funded key delivers trades within seconds.
   */
  private tradesConfirmed = false;
  /**
   * A fresh connection gets one round of trade subscriptions even after a refusal, in case the
   * key was funded since: either trades then arrive (and confirm), or the refusal comes back.
   */
  private retrySubscriptionsOnce = false;
  /** For health(): when start() ran, whether the socket is open, and what it last delivered. */
  private startedAt = 0;
  private open = false;
  private connects = 0;
  private lastLaunchAt = 0;
  private lastTradeAt = 0;
  /**
   * Launches, trades and traded mints counted by clock hour, for health(): the volume a funded
   * PumpPortal key would be billed for (0.01 SOL per 10,000 trade events) and a stored trade
   * stream would hold (coin simulator research 2026-12, step 1). Production ran with trades
   * refused, so nobody had measured it.
   */
  private hourStart = 0;
  private hourCounts = { launches: 0, trades: 0 };
  private hourMints = new Set<string>();
  private lastHour: { launches: number; trades: number; tradeMints: number } | null = null;
  /**
   * Why connections ended, for health() (PumpPortal stream investigation 2026-12-05). Production
   * reconnected 6 times in 10 hours and nothing said whether PumpPortal closed us (and with what
   * code) or checkIdle gave up on a silent socket, so a 2-hour gap on 12-04 could not be read back.
   */
  private serverCloses = 0;
  private idleDrops = 0;
  private lastCloseCode = 0;
  private notices = 0;
  /** When the current outage began: the socket closed or went silent. 0 while delivering. */
  private downSince = 0;
  private readonly noticeLoggedAt = new Map<string, number>();

  constructor(
    private readonly url: string,
    /** Null = no WebSocket available (the stream stays off). Defaults to the runtime's global. */
    private readonly ctor: WebSocketCtor | null = (globalThis as { WebSocket?: WebSocketCtor }).WebSocket ??
      null,
    opts: { tradeFlow?: boolean } = {},
  ) {
    this.book = opts.tradeFlow === false ? null : new TradeFlowBook();
  }

  /** The scan's interest: follow these mints' trades while it keeps asking. */
  watch(mints: readonly string[]): void {
    if (!this.book) return;
    for (const mint of this.book.watch(mints, Date.now())) this.pendingSubscribe.add(mint);
  }

  /** The order-flow features for a mint right now, or undefined when trade flow is off. */
  tradeFlow(mint: string): TradeFlowFeatures | undefined {
    const flow = this.book?.features(mint, Date.now());
    if (!flow || this.tradesConfirmed) return flow;
    // The dev's launch buy comes with the create message itself; everything else needs trades.
    return { ...EMPTY_TRADE_FLOW, devInitialBuySol: flow.devInitialBuySol };
  }

  /**
   * Whether the mint has had no trade since `sinceMs` on this stream (TradeFlowBook.quietSince);
   * false whenever the stream can't vouch for it (trade flow off, trades not confirmed or refused).
   */
  quietSince(mint: string, sinceMs: number): boolean {
    if (!this.book || !this.tradesConfirmed || this.tradesRefused) return false;
    return this.book.quietSince(mint, sinceMs);
  }

  /**
   * A coin's newest trades as this stream saw them (TradeFlowBook.recentTrades), the live tape's
   * page for a bonding coin; null whenever the stream can't vouch for them (trade flow off, trades
   * not confirmed or refused), or the coin isn't followed.
   */
  recentTrades(mint: string): StreamTapePage | null {
    if (!this.book || !this.tradesConfirmed || this.tradesRefused) return null;
    return this.book.recentTrades(mint);
  }

  /** Whether PumpPortal is refusing trade subscriptions on the current connection. */
  get tradeFlowRefused(): boolean {
    return this.tradesRefused;
  }

  /**
   * How the stream stands, for the scan heartbeat and pipeline-watch (program audit 2026-11-28,
   * FD-5). The stream was on no heartbeat: a connection down for hours only logged its
   * reconnects, and new launches then arrive from the other sources without the stream's
   * first-seconds inputs or its Mayhem flag. Numbers only, so /health/worker can carry it.
   * `launchAgeSec` counts from start() until the first launch arrives; `tradeAgeSec` is absent
   * until a trade has (a refused trade subscription never delivers one). `tracked` is the trade
   * book's size; `launchesLastHour`, `tradesLastHour` and `tradeMintsLastHour` count the last full
   * clock hour (absent until one has passed since start), the volume a funded key is billed for.
   * `serverCloses`, `idleDrops` and `lastCloseCode` say how connections have ended since boot (the
   * server closing us, or checkIdle giving up on a silent socket); `notices` counts PumpPortal's
   * non-data texts (see pumpPortalNotice); `downSec` is present while no data is arriving after a
   * drop, counting from the drop.
   */
  health(now: number = Date.now()): Record<string, number> {
    return {
      connected: this.open ? 1 : 0,
      connects: this.connects,
      launchAgeSec: Math.max(0, Math.round((now - (this.lastLaunchAt || this.startedAt || now)) / 1000)),
      ...(this.lastTradeAt ? { tradeAgeSec: Math.max(0, Math.round((now - this.lastTradeAt) / 1000)) } : {}),
      tradesRefused: this.tradesRefused ? 1 : 0,
      serverCloses: this.serverCloses,
      idleDrops: this.idleDrops,
      ...(this.lastCloseCode ? { lastCloseCode: this.lastCloseCode } : {}),
      notices: this.notices,
      ...(this.downSince ? { downSec: Math.max(0, Math.round((now - this.downSince) / 1000)) } : {}),
      ...(this.book ? { tracked: this.book.size } : {}),
      ...(this.rollHour(now)
        ? {
            launchesLastHour: this.lastHour!.launches,
            tradesLastHour: this.lastHour!.trades,
            tradeMintsLastHour: this.lastHour!.tradeMints,
          }
        : {}),
    };
  }

  /**
   * Moves the counters on to the clock hour `now` is in; true once a full hour has been counted.
   * An hour with no message at all counts as zeros, and the hour the worker started in is never
   * reported (it was only partly watched).
   */
  private rollHour(now: number): boolean {
    const hour = now - (now % HOUR_MS);
    if (hour === this.hourStart) return this.lastHour !== null;
    const startHour = this.startedAt - (this.startedAt % HOUR_MS);
    if (this.hourStart !== 0 && this.hourStart > startHour) {
      // A gap of a whole hour or more had no message at all: the last full hour counted nothing.
      this.lastHour =
        hour - this.hourStart === HOUR_MS
          ? { ...this.hourCounts, tradeMints: this.hourMints.size }
          : { launches: 0, trades: 0, tradeMints: 0 };
    }
    this.hourStart = hour;
    this.hourCounts = { launches: 0, trades: 0 };
    this.hourMints = new Set();
    return this.lastHour !== null;
  }

  /** Opens the connection. A no-op (logged once) when the runtime has no WebSocket. */
  start(): void {
    if (!this.ctor) {
      logger.warn("no WebSocket in this runtime (Node 22+ needed) - live discovery stream disabled");
      return;
    }
    this.stopped = false;
    this.startedAt = Date.now();
    this.connect();
    this.timers.push(setInterval(() => this.checkIdle(), IDLE_CHECK_INTERVAL_MS));
    if (this.book) {
      this.timers.push(setInterval(() => this.flushSubscriptions(), FLUSH_INTERVAL_MS));
      this.timers.push(setInterval(() => this.evict(), EVICT_INTERVAL_MS));
    }
    for (const t of this.timers) t.unref?.();
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.socket?.close();
    this.socket = null;
    this.open = false;
  }

  /** Everything buffered since the last drain, oldest first, and empties the buffer. */
  drain(): StreamEvent[] {
    const events = [...this.buffer.values()];
    this.buffer.clear();
    return events;
  }

  /**
   * The launches created since the last drain, newest first, left buffered for the scan: what
   * EntryWatch checks between cycles, since a launch that crosses the band's floor in its first
   * seconds would otherwise wait for the next cycle to be noticed at all.
   */
  pendingLaunches(): string[] {
    return [...this.buffer.values()]
      .filter((e) => e.kind === "create")
      .map((e) => e.mintAddress)
      .reverse();
  }

  /**
   * Pump.fun's Mayhem flag for a recent launch as PumpPortal relayed it, or undefined when it
   * announced none (mayhemMode.ts setMayhemRelay, MAYHEM_FROM_PUMPPORTAL).
   */
  relayedMayhem(mint: string): boolean | undefined {
    return this.mayhemFlags.get(mint);
  }

  /** One launch created since the last drain, left buffered: what the entry fast path records it from. */
  pendingLaunch(mint: string): StreamEvent | undefined {
    const event = this.buffer.get(mint);
    return event?.kind === "create" ? event : undefined;
  }

  /**
   * Visible for tests: what an incoming message does. True when it was data (a launch, graduation
   * or trade), false for anything else - PumpPortal's acks and notices included.
   */
  handleMessage(raw: string, at: number = Date.now()): boolean {
    let msg: PumpPortalMessage;
    try {
      msg = JSON.parse(raw) as PumpPortalMessage;
    } catch {
      return false;
    }
    if (typeof msg !== "object" || msg === null) return false;
    const notice = isTradeSubscriptionRefusal(msg) ? null : pumpPortalNotice(msg);
    if (notice !== null) {
      this.notices += 1;
      const loggedAt = this.noticeLoggedAt.get(notice);
      if (loggedAt === undefined || at - loggedAt >= NOTICE_LOG_INTERVAL_MS) {
        if (this.noticeLoggedAt.size >= 50) this.noticeLoggedAt.clear();
        this.noticeLoggedAt.set(notice, at);
        logger.warn("PumpPortal notice", { notice });
      }
      return false;
    }
    if (this.book) {
      if (isTradeSubscriptionRefusal(msg)) {
        this.tradesRefused = true;
        this.tradesConfirmed = false;
        this.retrySubscriptionsOnce = false;
        this.pendingSubscribe.clear();
        if (!this.refusalLogged) {
          this.refusalLogged = true;
          logger.warn(
            "PumpPortal refused trade subscriptions: order-flow inputs stay null until PUMPPORTAL_WS_URL carries ?api-key= for a wallet funded with 0.02+ SOL",
          );
        }
        return false;
      }
      const flow = parseFlowMessage(msg, at);
      if (flow && "trade" in flow) {
        this.book.trade(flow.trade);
        this.lastTradeAt = at;
        this.rollHour(at);
        this.hourCounts.trades += 1;
        this.hourMints.add(flow.trade.mint);
        this.tradesConfirmed = true;
        this.tradesRefused = false;
        return true;
      }
      if (flow && "launch" in flow && this.book.launch(flow.launch)) this.subscribeNow(flow.launch.mint);
    }
    const event = parsePumpPortalMessage(raw, new Date(at));
    if (!event) return false;
    if (event.kind === "create") {
      this.lastLaunchAt = at;
      this.rollHour(at);
      this.hourCounts.launches += 1;
    }
    if (event.isMayhemMode !== undefined && !this.mayhemFlags.has(event.mintAddress)) {
      this.mayhemFlags.set(event.mintAddress, event.isMayhemMode);
      // Insertion order: the oldest launches go first.
      for (const old of this.mayhemFlags.keys()) {
        if (this.mayhemFlags.size <= MAX_MAYHEM_FLAGS) break;
        this.mayhemFlags.delete(old);
      }
    }
    // The book's live-tape page ends with the curve: from here the coin's trades are the pool's.
    if (event.kind === "migrate") this.book?.migrated(event.mintAddress, at);
    // A graduation outranks a creation for the same mint - it's the newer, stronger signal.
    const existing = this.buffer.get(event.mintAddress);
    if (existing?.kind === "migrate" && event.kind === "create") return true;
    if (!existing && this.buffer.size >= MAX_BUFFERED) return true;
    this.buffer.set(event.mintAddress, event);
    return true;
  }

  /**
   * Replaces a connection that has gone quiet. Reconnecting used to hang off the close event
   * alone, and a half-open TCP connection (or a server that stops sending) never fires one - so
   * discovery and trade flow went silently dead until the worker restarted. Launches arrive every
   * few seconds, so this long with nothing, or a connect that never completes, is a dead socket.
   * Visible for tests.
   */
  checkIdle(now: number = Date.now()): void {
    const socket = this.socket;
    if (!socket || this.stopped || now - this.lastActivityAt < IDLE_TIMEOUT_MS) return;
    logger.warn("stream silent, reconnecting", { silentForMs: now - this.lastActivityAt });
    this.idleDrops += 1;
    if (!this.downSince) this.downSince = this.lastActivityAt;
    this.socket = null;
    this.open = false;
    try {
      socket.close();
    } catch {
      // Already closing - it is being dropped either way.
    }
    this.scheduleReconnect();
  }

  private connect(): void {
    let socket: WebSocket;
    try {
      socket = new this.ctor!(this.url);
    } catch (err) {
      logger.warn("could not open stream", { error: String(err) });
      if (!this.downSince) this.downSince = Date.now();
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    this.lastActivityAt = Date.now();
    socket.addEventListener("open", () => {
      this.lastActivityAt = Date.now();
      if (this.socket === socket) {
        this.open = true;
        this.connects += 1;
      }
      // One connection, both subscriptions - PumpPortal asks clients not to open one per topic.
      socket.send(JSON.stringify({ method: "subscribeNewToken" }));
      socket.send(JSON.stringify({ method: "subscribeMigration" }));
      // A fresh connection has no trade subscriptions: everything tracked goes back on the list.
      // It also gets one more try at them, in case the key was funded since the last refusal -
      // but the refusal itself stands until a trade actually arrives. Clearing it here reported
      // the book's empty windows as zero buyers and zero trades to any scan cycle that ran in the
      // seconds between a reconnect and the next refusal notice.
      this.tradesConfirmed = false;
      this.retrySubscriptionsOnce = true;
      // Trades sent while the socket was down are gone: the book must not count windows with
      // that hole in them as fully watched once the first trade confirms the new connection.
      this.book?.streamGap(Date.now());
      if (this.book) for (const mint of this.book.trackedMints()) this.pendingSubscribe.add(mint);
      logger.info("stream connected");
    });
    socket.addEventListener("message", (event: MessageEvent) => {
      const current = this.socket === socket;
      if (current) this.lastActivityAt = Date.now();
      const data = typeof event.data === "string" && this.handleMessage(event.data);
      if (current && data) {
        // Reset on delivered data, not on open and not on any message: PumpPortal acks every
        // subscribe the moment we connect, so resetting on that (as until 2026-12-05) meant a
        // server that accepts, acks and then drops or starves us - a rate limit, a ban (they
        // last an hour), its own feed stalled - was redialled every 2 s or every idle timeout
        // without ever backing off, which is the pattern PumpPortal times clients out for.
        this.backoffMs = MIN_BACKOFF_MS;
        this.downSince = 0;
      }
    });
    socket.addEventListener("error", () => {
      // The close event that follows carries the reconnect; logging here would double up.
    });
    socket.addEventListener("close", (event: Event) => {
      // A socket checkIdle already replaced closing late must not start a second connection.
      if (this.socket !== socket) return;
      const { code, reason } = event as Event & { code?: unknown; reason?: unknown };
      this.serverCloses += 1;
      if (typeof code === "number") this.lastCloseCode = code;
      if (!this.downSince) this.downSince = Date.now();
      // The close code and reason are the only account PumpPortal gives of a drop (1006: the
      // connection was cut with no close frame; 1008/1013/4xxx: a policy, overload or ban).
      logger.warn("stream closed", {
        code,
        reason: typeof reason === "string" ? reason.slice(0, 200) : undefined,
        wasOpen: this.open,
      });
      this.socket = null;
      this.open = false;
      if (!this.stopped) this.scheduleReconnect();
    });
  }

  /**
   * A new launch's trades are subscribed to at once rather than on the next flush: its first
   * seconds are the snipers and bundles the early-buyer and first-25 features exist to see, and
   * waiting up to FLUSH_INTERVAL_MS for the batch missed them. Queued when the socket isn't open.
   */
  private subscribeNow(mint: string): void {
    if (this.tradesRefused && !this.retrySubscriptionsOnce) return;
    const socket = this.socket;
    if (!socket || socket.readyState !== 1) {
      this.pendingSubscribe.add(mint);
      return;
    }
    socket.send(JSON.stringify({ method: "subscribeTokenTrade", keys: [mint] }));
  }

  /** Sends queued trade subscriptions, in chunks. Kept queued while disconnected. */
  flushSubscriptions(): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== 1 || this.pendingSubscribe.size === 0) return;
    if (this.tradesRefused && !this.retrySubscriptionsOnce) {
      this.pendingSubscribe.clear();
      return;
    }
    this.retrySubscriptionsOnce = false;
    const keys = [...this.pendingSubscribe].filter((m) => this.book?.has(m));
    this.pendingSubscribe.clear();
    for (let i = 0; i < keys.length; i += SUBSCRIBE_CHUNK) {
      socket.send(
        JSON.stringify({ method: "subscribeTokenTrade", keys: keys.slice(i, i + SUBSCRIBE_CHUNK) }),
      );
    }
  }

  private evict(): void {
    if (!this.book) return;
    const dropped = this.book.evict(Date.now());
    for (const m of dropped) this.pendingSubscribe.delete(m);
    const socket = this.socket;
    if (dropped.length === 0 || !socket || socket.readyState !== 1) return;
    for (let i = 0; i < dropped.length; i += SUBSCRIBE_CHUNK) {
      socket.send(
        JSON.stringify({ method: "unsubscribeTokenTrade", keys: dropped.slice(i, i + SUBSCRIBE_CHUNK) }),
      );
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(MAX_BACKOFF_MS, this.backoffMs * 2);
    logger.warn("stream disconnected, reconnecting", { inMs: delay });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}
