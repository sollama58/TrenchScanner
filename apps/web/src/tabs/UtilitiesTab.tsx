import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, ApiError, post, type Card } from "../api";
import {
  BurnUncertainError,
  burnWallet,
  claimCreditBurn,
  clearPendingBurn,
  describeBurnError,
  formatTokens,
  PENDING_CREDIT_KEY,
  readPendingBurn,
  sendBurn,
  type BurnBalance,
  type BurnWallet,
  type PendingBurn,
} from "../burn";
import { usePolling, viewForMint } from "../hooks";
import { ago, shortAddress, tokenLabel } from "../format";
import { TokenImage } from "../components/TokenImage";
import { onWalletsChanged } from "../wallet";
import { openWallet } from "../walletModal";
import { Skeleton } from "../components/Skeleton";
import { TokenModal } from "../components/TokenModal";
import {
  ChartIcon,
  ClockIcon,
  EditIcon,
  FlameIcon,
  SearchIcon,
  SlidersIcon,
  StarIcon,
  ToolsIcon,
  UsersIcon,
  WalletIcon,
  type IconProps,
} from "../components/Icons";
import { WatchlistManager } from "../components/WatchlistManager";
import { WATCHLIST_CAP } from "../watchlist";
import { WalletsToWatch } from "../components/WalletsToWatch";
import { TrackedWalletsPanel } from "../components/TrackedWallets";
import { GetAsdfCard } from "../components/GetAsdf";
import { BuyAsdfDialog } from "../components/BuyAsdfDialog";
import { SideWalletChecker } from "./SideWalletChecker";
import { NewPairs } from "./NewPairs";

/** Why a lookup costs nothing (apps/api lookupGate.ts freeLookupReason), or "open" for a re-open. */
export type FreeReason = "tracked" | "traded" | "own" | "open";

/** Mirrors apps/api/src/routes/utilities.ts GET /utilities/quote. */
interface LookupQuote {
  utility: "token" | "wallet";
  subject: string;
  cost: number;
  free: FreeReason | null;
}

/** The short label for a free lookup, shown in place of its price. */
export function freeLabel(reason: FreeReason): string {
  switch (reason) {
    case "tracked":
      return "Free, already tracked";
    case "traded":
      return "Free, you traded it";
    case "own":
      return "Free, your wallet";
    case "open":
      return "Free, already open";
  }
}

/** Why it's free, in a sentence under the form. */
function freeNote(reason: FreeReason, utility: "token" | "wallet"): string {
  const what = utility === "token" ? "coin" : "wallet";
  switch (reason) {
    case "tracked":
      return `TrenchScanner already tracks this ${what}, so looking it up costs no credits.`;
    case "traded":
      return "You traded this coin with Pro Mode, so looking it up costs no credits.";
    case "own":
      return "This is your own wallet, so looking it up costs no credits.";
    case "open":
      return "You looked this up within the last hour, so it opens again free.";
  }
}

/** How long the form waits after the address changes before asking what it would cost. */
const QUOTE_DEBOUNCE_MS = 250;

/** Mirrors apps/api/src/routes/utilities.ts GET /utilities. */
export interface UtilitiesOverview {
  balance: number;
  prices: { tokensPerCredit: number; cost: { token: number; wallet: number } };
  burn: { mint: string; decimals: number; memo: string };
  reopenMinutes: number;
  /** A subscriber's free daily credits, used before the balance; null without a subscription. */
  daily: { allowance: number; left: number; nextAt: string | null } | null;
  lookups: {
    /** A Utilities lookup, or one of Asyl's chain tools paid in credits. */
    utility: "token" | "wallet" | "asyl-deposits" | "asyl-bridges" | null;
    subject: string | null;
    cost: number;
    /** How much of `cost` the free daily credits paid. */
    freeCredits: number;
    at: string;
    open: boolean;
    /** Why looking it up again would be free right now, or null when it costs credits. */
    free: FreeReason | null;
    token: {
      mintAddress: string;
      symbol: string | null;
      name: string | null;
      imageUrl: string | null;
    } | null;
  }[];
}

/** Mirrors apps/api/src/routes/utilities.ts UtilityTokenView. */
interface UtilityTokenView {
  mint: string;
  paidAt: string;
  scan: "scanning" | "scanned";
  card: Card;
}

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Most credits one burn redeems from this panel; more takes another burn. */
const MAX_CREDITS_PER_BURN = 100;
/** One-tap amounts, shown when the wallet holds enough $ASDFASDFA for them. */
const CREDIT_PICKS = [1, 10, 25, 50, 100];
const CLAIM_EVERY_MS = 5_000;
const CLAIM_SLOW_AFTER_MS = 120_000;
export const SYMBOL = "$ASDFASDFA";

type Stage = "connecting" | "preparing" | "signing" | "sending";
const STAGE_TEXT: Record<Stage, string> = {
  connecting: "Opening wallet…",
  preparing: "Preparing…",
  signing: "Approve in your wallet…",
  sending: "Sending…",
};

/**
 * A credit count: whole credits as they are, a balance with burned credits in it to two decimals
 * (the burned pot is held in ASDF, so it can hold part of a credit).
 */
export const creditCount = (n: number) =>
  n.toLocaleString(
    "en-US",
    Number.isInteger(n) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 },
  );
export const plural = (n: number, one: string) => `${creditCount(n)} ${one}${n === 1 ? "" : "s"}`;

/** A lookup's price, with the free daily credits left when the reader has them. */
export function costLabel(cost: number, daily: UtilitiesOverview["daily"] | undefined): string {
  const price = plural(cost, "credit");
  return daily ? `${price} · ${daily.left} free left` : price;
}

/**
 * The free daily credits beside the balance: how many are left of the allowance, and when the next
 * one comes back once some are used (the allowance is a rolling 24 hours, so it never stacks).
 */
export function DailyFreeLine({ daily }: { daily: UtilitiesOverview["daily"] }) {
  if (!daily) return null;
  const back =
    daily.nextAt && daily.left < daily.allowance
      ? `, next back at ${new Date(daily.nextAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
      : "";
  return (
    <p className="small muted util-daily">
      + {daily.left} of {daily.allowance} free daily credits left{back}. They are used first and only pay for
      lookups.
    </p>
  );
}

/** Why a lookup was refused, in words: the API's own message when it sent one. */
function lookupError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 429)
      return "Too many lookups at once. Wait a minute, then try again. No credit was used.";
    return e.message || `The server answered ${e.status}. No credit was used.`;
  }
  return e instanceof Error ? e.message : String(e);
}

/**
 * The Utilities tab: lookups paid for with Burn Credits, which a wallet earns by burning
 * $ASDFASDFA (100 per credit unless an admin changes it). A credit is taken only once a lookup
 * succeeds, and a lookup can be re-opened free for an hour.
 * Behind the subscription, like every other tab: credits pay for each lookup on top of it.
 *
 * A toolbar beside the tools (user ask 2026-10-17) jumps to each one and marks the one in view:
 * a labeled rail on a wide window, icons alone on a narrower one, a strip along the top on a phone.
 */
export function UtilitiesTab({ walletAddress }: { walletAddress: string }) {
  const { data, error, reload } = usePolling<UtilitiesOverview>("/utilities", 60_000);
  const [openMint, setOpenMint] = useState<string | null>(null);

  return (
    <div className="utilities">
      <ToolRail />
      <div className="stack util-main">
        <header className="util-intro">
          <span className="eyebrow">
            <ToolsIcon size={13} /> Utilities
          </span>
          <h1>Look up any coin or wallet</h1>
          <p className="muted">
            Each lookup costs Burn Credits, which you get by burning {SYMBOL} from this wallet. A credit is
            only taken once the lookup works, and you can re-open it free for an hour. Coins and wallets
            TrenchScanner already tracks are free to look up, and the form says so before you run it. The coin
            simulator, New Pairs, the Side Wallet Checker and Wallets to watch are free. With Pro Mode you can
            also label up to 25 wallets of your own, seen by you alone. Subscribers also get 5 free credits a
            day, used before their balance.
          </p>
        </header>

        <div id="util-credits" className="util-anchor">
          <CreditsPanel walletAddress={walletAddress} data={data} error={error} onCredited={reload} />
        </div>

        <div className="util-grid">
          <div id="util-token" className="util-anchor">
            <LookupCard utility="token" data={data} onOpened={(mint) => (setOpenMint(mint), reload())} />
          </div>
          <div id="util-wallet" className="util-anchor">
            <LookupCard utility="wallet" data={data} onOpened={(wallet) => (openWallet(wallet), reload())} />
          </div>
        </div>

        <div id="util-simulator" className="util-anchor">
          <SimulatorCard />
        </div>

        <div id="util-newpairs" className="util-anchor">
          <NewPairs />
        </div>

        <div id="util-watchlist" className="util-anchor">
          <section className="panel util-watchlist">
            <header className="section-head">
              <div>
                <span className="eyebrow">
                  <StarIcon size={13} /> Watchlist
                </span>
                <h2>Your watchlist</h2>
                <p className="faint small">
                  Up to {WATCHLIST_CAP} tokens, shown on the Live tab&apos;s market bar. Star them on any card
                  or add them here, and put them in the order you want. Free.
                </p>
              </div>
            </header>
            <WatchlistManager />
          </section>
        </div>

        <div id="util-sides" className="util-anchor">
          <SideWalletChecker />
        </div>

        <div id="util-watch" className="util-anchor">
          <WalletsToWatch />
        </div>

        <div id="util-labels" className="util-anchor">
          <TrackedWalletsPanel upsell />
        </div>

        <div id="util-recent" className="util-anchor">
          <RecentLookups
            data={data}
            onOpen={(utility, subject) => (utility === "wallet" ? openWallet(subject) : setOpenMint(subject))}
            onPaid={reload}
          />
        </div>
      </div>

      {openMint && (
        <UtilityTokenModal
          key={openMint}
          mint={openMint}
          lookups={data?.lookups}
          onClose={() => {
            setOpenMint(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

/**
 * The way into the coin simulator, #simulator (user ask 2026-12-05: its own page, "accessible
 * for users via the Utility page"). Free: it reads a generic coin, not a lookup.
 */
function SimulatorCard() {
  return (
    <section className="panel util-sim">
      <div className="util-sim-copy">
        <span className="eyebrow brand-eyebrow">
          <SlidersIcon size={13} /> Coin simulator · Free
        </span>
        <h2>Build a coin. See how it runs.</h2>
        <p className="muted small">
          Start from a typical coin and move its knobs: who holds the supply, the dev buy, bundles, holders,
          KOLs and its story. Read its odds of a 2x before the stop, and where the 150 most similar real coins
          went in their first 15 minutes. Share the result as an image or a link.
        </p>
        <a className="button primary" href="#simulator" onClick={() => window.scrollTo({ top: 0 })}>
          Open the simulator
        </a>
      </div>
      <svg className="util-sim-art" viewBox="0 0 240 120" aria-hidden>
        <path
          className="c1"
          d="M8,70 C60,62 90,40 130,30 C170,20 200,14 232,8 L232,92 C200,96 170,94 130,92 C90,88 60,80 8,74 Z"
        />
        <path
          className="c2"
          d="M8,71 C60,66 90,54 130,48 C170,42 200,40 232,38 L232,70 C200,72 170,72 130,72 C90,72 60,74 8,73 Z"
        />
        <path className="m" d="M8,72 C60,68 90,62 130,58 C170,54 200,52 232,52" />
        <line className="t" x1="8" x2="232" y1="34" y2="34" />
      </svg>
    </section>
  );
}

/** The toolbar's stops, in page order: each the id of the block it jumps to. */
const TOOLS: { id: string; label: string; short: string; Icon: (p: IconProps) => React.ReactElement }[] = [
  { id: "util-credits", label: "Burn Credits", short: "Credits", Icon: FlameIcon },
  { id: "util-token", label: "Coin lookup", short: "Coin", Icon: ChartIcon },
  { id: "util-wallet", label: "Wallet lookup", short: "Wallet", Icon: SearchIcon },
  { id: "util-simulator", label: "Coin simulator", short: "Simulate", Icon: SlidersIcon },
  { id: "util-newpairs", label: "New Pairs", short: "New", Icon: ChartIcon },
  { id: "util-watchlist", label: "Watchlist", short: "Watchlist", Icon: StarIcon },
  { id: "util-sides", label: "Side Wallet Checker", short: "Sides", Icon: UsersIcon },
  { id: "util-watch", label: "Wallets to watch", short: "Watch", Icon: WalletIcon },
  { id: "util-labels", label: "Wallet labels", short: "Labels", Icon: EditIcon },
  { id: "util-recent", label: "Your lookups", short: "Recent", Icon: ClockIcon },
];

/** The quick links to each tool, the one in view marked as it scrolls. */
function ToolRail() {
  const [active, setActive] = useState(TOOLS[0]!.id);
  useEffect(() => {
    // The last tool whose top has passed a line a third of the way down the window is the one in
    // view; at the very bottom of the page, the last tool, however short.
    const onScroll = () => {
      const line = window.innerHeight / 3;
      let current = TOOLS[0]!.id;
      for (const t of TOOLS) {
        const el = document.getElementById(t.id);
        if (el && el.getBoundingClientRect().top <= line) current = t.id;
      }
      const end = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      setActive(end ? TOOLS[TOOLS.length - 1]!.id : current);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);
  // The top bar wraps to two rows on a narrower window: the rail sits just under it, whatever its
  // height, and so does a tool it jumps to.
  useEffect(() => {
    const bar = document.querySelector<HTMLElement>(".topbar");
    if (!bar || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const set = () =>
      root.style.setProperty("--util-topbar-h", `${Math.ceil(bar.getBoundingClientRect().height)}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(bar);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--util-topbar-h");
    };
  }, []);
  const go = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
    setActive(id);
  };
  return (
    <nav className="util-rail" aria-label="Tools">
      <ul>
        {TOOLS.map(({ id, label, short, Icon }) => (
          <li key={id}>
            <button
              type="button"
              className={id === active ? "on" : ""}
              aria-current={id === active ? "true" : undefined}
              title={label}
              onClick={() => go(id)}
            >
              <Icon size={16} />
              <span className="util-rail-label">{label}</span>
              <span className="util-rail-short">{short}</span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The balance, and burning for more. */
function CreditsPanel({
  walletAddress,
  data,
  error,
  onCredited,
}: {
  walletAddress: string;
  data: UtilitiesOverview | null;
  error: Error | null;
  onCredited: () => void;
}) {
  return (
    <section className="panel util-credits">
      <header className="section-head">
        <div>
          <span className="eyebrow">
            <FlameIcon size={13} /> Burn Credits
          </span>
          <h2>Your balance</h2>
        </div>
        <div className="util-balance" aria-live="polite">
          {data ? (
            <>
              <span className="num">{creditCount(data.balance)}</span>
              <small className="muted">credit{data.balance === 1 ? "" : "s"}</small>
            </>
          ) : (
            <span className="num muted">–</span>
          )}
        </div>
      </header>
      {data && <DailyFreeLine daily={data.daily} />}
      {error && !data ? (
        <p className="error small">Couldn&apos;t load your credits: {error.message}</p>
      ) : !data ? (
        <Skeleton lines={2} />
      ) : (
        <>
          <dl className="facts util-rates">
            <div>
              <dt>1 credit</dt>
              <dd className="num">
                {data.prices.tokensPerCredit.toLocaleString("en-US")} {SYMBOL}
              </dd>
            </div>
            <div>
              <dt>Token lookup</dt>
              <dd className="num">{plural(data.prices.cost.token, "credit")}</dd>
            </div>
            <div>
              <dt>Wallet lookup</dt>
              <dd className="num">{plural(data.prices.cost.wallet, "credit")}</dd>
            </div>
          </dl>
          <CreditBurn walletAddress={walletAddress} overview={data} onCredited={onCredited} />
        </>
      )}
    </section>
  );
}

/**
 * Burn for credits: pick how many, see what burns, approve in the wallet. The burn carries the
 * Burn Credits tag, so it buys credits and never subscription time; the API reads it back from the
 * chain and credits it once (and the burn reconciler does, if this tab closes first).
 */
export function CreditBurn({
  walletAddress,
  overview,
  onCredited,
}: {
  walletAddress: string;
  overview: UtilitiesOverview;
  onCredited: () => void;
}) {
  const [balance, setBalance] = useState<BurnBalance | null>(null);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [balanceKey, setBalanceKey] = useState(0);
  const [wanted, setWanted] = useState(10);
  const [wallet, setWallet] = useState<BurnWallet | null>(() => burnWallet(walletAddress));
  const [stage, setStage] = useState<Stage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingBurn | null>(() =>
    readPendingBurn(walletAddress, PENDING_CREDIT_KEY),
  );
  const [pendingNote, setPendingNote] = useState<string | null>(null);
  const [pendingSlow, setPendingSlow] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  // The Buy $ASDFASDFA popup from "Get $ASDFASDFA", with a credit pick's SOL.
  const [buying, setBuying] = useState<{ sol?: number } | null>(null);
  const starting = useRef(false);
  const onCreditedRef = useRef(onCredited);
  onCreditedRef.current = onCredited;

  useEffect(() => {
    const refresh = () => setWallet(burnWallet(walletAddress));
    refresh();
    const off = onWalletsChanged(refresh);
    const late = setTimeout(refresh, 2_000);
    window.addEventListener("focus", refresh);
    return () => {
      off();
      clearTimeout(late);
      window.removeEventListener("focus", refresh);
    };
  }, [walletAddress]);

  useEffect(() => {
    let live = true;
    setBalanceError(null);
    api<BurnBalance>("/subscription/balance")
      .then((b) => live && setBalance(b))
      .catch((e: unknown) => live && setBalanceError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [balanceKey]);

  // While a sent burn waits to be credited, keep asking (the reconciler credits it regardless).
  useEffect(() => {
    if (!pending) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      clearPendingBurn(PENDING_CREDIT_KEY);
      setPending(null);
      setPendingNote(null);
      setPendingSlow(false);
      setBalanceKey((k) => k + 1);
    };
    const check = async () => {
      const r = await claimCreditBurn(pending.signature);
      if (!live) return;
      if (r.status === "credited") {
        settle();
        setDone(r.credits ?? pending.months);
        onCreditedRef.current();
        return;
      }
      if (r.status === "rejected" || r.status === "held") {
        settle();
        setError(r.message);
        return;
      }
      const slow = Date.now() - pending.at > CLAIM_SLOW_AFTER_MS;
      setPendingSlow(slow);
      timer = setTimeout(check, slow ? CLAIM_EVERY_MS * 3 : CLAIM_EVERY_MS);
    };
    void check();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [pending]);

  const decimals = overview.burn.decimals;
  const perCredit = BigInt(overview.prices.tokensPerCredit) * 10n ** BigInt(decimals);
  const source = balance?.accounts[0] ?? null;
  const largest = source ? BigInt(source.rawAmount) : 0n;
  const total = balance ? BigInt(balance.totalRaw) : 0n;
  const affordable = perCredit > 0n ? Math.min(MAX_CREDITS_PER_BURN, Number(largest / perCredit)) : 0;
  const chosen = Math.max(
    1,
    Math.min(Number.isFinite(wanted) ? Math.floor(wanted) : 1, Math.max(affordable, 1)),
  );
  const raw = perCredit * BigInt(chosen);
  const busy = stage !== null;

  const burn = async (w: BurnWallet) => {
    if (!source || starting.current || pending) return;
    starting.current = true;
    setError(null);
    setDone(null);
    setStage("connecting");
    try {
      const signature = await sendBurn({
        wallet: w,
        owner: walletAddress,
        tokenAccount: source.address,
        mint: overview.burn.mint,
        decimals,
        rawAmount: raw,
        months: chosen,
        memo: overview.burn.memo,
        pendingKey: PENDING_CREDIT_KEY,
        onStage: setStage,
      });
      setPending({ signature, wallet: walletAddress, months: chosen, at: Date.now() });
    } catch (e) {
      if (e instanceof BurnUncertainError) {
        setPending({ signature: e.signature, wallet: walletAddress, months: chosen, at: Date.now() });
        setPendingNote(e.message);
      } else {
        console.error("Credit burn failed", e);
        setError(describeBurnError(e, w.name));
      }
    } finally {
      starting.current = false;
      setStage(null);
    }
  };

  if (pending) {
    return (
      <div className="burn util-burn" aria-live="polite">
        <p>
          <strong>{pendingNote ? "Checking on your burn." : "Burn sent."}</strong> Waiting for Solana to
          finalise it, usually under a minute. Your credits show here as soon as it does.
        </p>
        {pendingNote && <p className="muted small">{pendingNote}</p>}
        {pendingSlow && (
          <p className="muted small">
            This is taking longer than usual. If your wallet shows the burn went through, your credits arrive
            on their own within a few minutes. If it failed or was never sent, nothing was burned.
          </p>
        )}
        <p className="small">
          <a href={`https://solscan.io/tx/${pending.signature}`} target="_blank" rel="noreferrer">
            View the transaction
          </a>
          {pendingSlow && " · "}
          {pendingSlow && (
            <button
              type="button"
              className="link"
              onClick={() => {
                clearPendingBurn(PENDING_CREDIT_KEY);
                setPending(null);
                setPendingNote(null);
                setPendingSlow(false);
                setBalanceKey((k) => k + 1);
              }}
            >
              Dismiss
            </button>
          )}
        </p>
      </div>
    );
  }

  return (
    <div className="burn util-burn">
      {done !== null && (
        <p className="notice" role="status">
          Burn credited: {plural(done, "credit")} added.
        </p>
      )}
      {balanceError ? (
        <p className="error small">
          Couldn&apos;t read your {SYMBOL}: {balanceError}{" "}
          <button type="button" className="link" onClick={() => setBalanceKey((k) => k + 1)}>
            Try again
          </button>
        </p>
      ) : !balance ? (
        <p className="muted small">Reading your {SYMBOL}…</p>
      ) : affordable < 1 ? (
        <GetAsdfCard mint={overview.burn.mint} onBuy={(sol) => setBuying({ sol })} picks>
          This wallet holds {formatTokens(total, decimals)} {SYMBOL}
          {total > largest && largest > 0n ? ` (${formatTokens(largest, decimals)} in one account)` : ""}. One
          credit needs {overview.prices.tokensPerCredit.toLocaleString("en-US")}.{" "}
          <button type="button" className="link" onClick={() => setBalanceKey((k) => k + 1)}>
            Check again
          </button>
        </GetAsdfCard>
      ) : (
        <>
          <div className="burn-pick">
            <label htmlFor="credit-count">Credits to redeem</label>
            <div className="util-picks" role="group" aria-label="Quick amounts">
              {CREDIT_PICKS.filter((p) => p <= affordable).map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`small-btn${chosen === p ? " active" : ""}`}
                  aria-pressed={chosen === p}
                  disabled={busy}
                  onClick={() => setWanted(p)}
                >
                  {p}
                </button>
              ))}
            </div>
            <input
              id="credit-count"
              className="util-count num"
              type="number"
              inputMode="numeric"
              min={1}
              max={affordable}
              step={1}
              value={wanted}
              disabled={busy}
              onChange={(e) => setWanted(Number(e.target.value))}
            />
            <span className="faint small">
              Up to {affordable.toLocaleString("en-US")} · balance {formatTokens(total, decimals)} {SYMBOL}
            </span>
          </div>
          {!wallet ? (
            <p className="muted small">
              The wallet you signed in with ({shortAddress(walletAddress)}) isn&apos;t available in this
              browser. Burning only works from that wallet: sign out, then sign in again with it here.
            </p>
          ) : (
            <div className="burn-actions">
              <button type="button" className="primary" disabled={busy} onClick={() => void burn(wallet)}>
                {stage
                  ? STAGE_TEXT[stage]
                  : `Redeem ${plural(chosen, "credit")} (burns ${formatTokens(raw, decimals)} ${SYMBOL})`}
              </button>
              <span className="faint small">
                Burned tokens are destroyed for good. Your wallet asks you to approve first.
              </span>
            </div>
          )}
        </>
      )}
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      {buying && (
        <BuyAsdfDialog
          owner={walletAddress}
          mint={overview.burn.mint}
          balance={balance}
          initialSol={buying.sol}
          onClose={() => setBuying(null)}
          onBought={() => setBalanceKey((k) => k + 1)}
          picks
        />
      )}
    </div>
  );
}

/** What each lookup card says and where it posts. */
const LOOKUP_CARDS = {
  token: {
    path: "/utilities/token",
    field: "mint",
    eyebrow: "Token lookup",
    title: "Scan any coin",
    short: "Coin scanner",
    blurb:
      "Paste a contract address for the same view as a coin on the feed: its chart, holders, safety checks, flagged wallets and TokenSage's read. It gets a fresh scan and a fresh TokenSage read.",
    placeholder: "Contract address (CA)",
    label: "Token contract address",
  },
  wallet: {
    path: "/utilities/wallet",
    field: "wallet",
    eyebrow: "Wallet lookup",
    title: "Look into any wallet",
    short: "Wallet scanner",
    blurb:
      "Paste a wallet address to see its full profile: what it holds, who funded it, its risk score and how it traded the coins we track.",
    placeholder: "Wallet address",
    label: "Wallet address",
  },
} as const;

/**
 * Paste an address, pay a credit, see the coin or wallet as the dashboard's own view shows it.
 * `compact` is the utility panel's version (UtilityDrawer): a short title, no blurb.
 */
export function LookupCard({
  utility,
  data,
  onOpened,
  compact = false,
}: {
  utility: "token" | "wallet";
  data: UtilitiesOverview | null;
  onOpened: (address: string) => void;
  compact?: boolean;
}) {
  const card = LOOKUP_CARDS[utility];
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const price = data?.prices.cost[utility] ?? 1;
  const value = address.trim();
  const valid = ADDRESS_RE.test(value);
  const open = data?.lookups.some((l) => l.utility === utility && l.subject === value && l.open) ?? false;
  // What this address would cost, asked of the server once it is pasted. The server decides the
  // charge again when the lookup runs; this only lets the form say "Free" first.
  const [quote, setQuote] = useState<LookupQuote | null>(null);
  useEffect(() => {
    if (!valid) return;
    let live = true;
    const id = setTimeout(() => {
      const q = new URLSearchParams({ utility, subject: value });
      api<LookupQuote>(`/utilities/quote?${q.toString()}`)
        .then((r) => live && setQuote(r))
        .catch(() => live && setQuote(null));
    }, QUOTE_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [utility, value, valid]);
  const known = valid && quote?.subject === value ? quote : null;
  const free: FreeReason | null = known?.free ?? (open ? "open" : null);
  const cost = known ? known.cost : price;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await post<{ charged: number; balance: number }>(card.path, { [card.field]: value });
      setAddress("");
      onOpened(value);
    } catch (err) {
      setError(lookupError(err));
    } finally {
      setBusy(false);
    }
  };

  const Icon = utility === "token" ? ChartIcon : compact ? WalletIcon : SearchIcon;
  const Wrap = compact ? "div" : "section";
  return (
    <Wrap className={compact ? "util-card util-card-compact" : "panel util-card"}>
      {compact ? (
        <header className="util-col-head">
          <h3>
            <Icon size={14} /> {card.short}
          </h3>
          <CostPill free={free} cost={cost} daily={data?.daily} />
        </header>
      ) : (
        <header className="section-head">
          <div>
            <span className="eyebrow">
              <Icon size={13} /> {card.eyebrow}
            </span>
            <h2>{card.title}</h2>
          </div>
          <CostPill free={free} cost={cost} daily={data?.daily} />
        </header>
      )}
      {!compact && <p className="muted small">{card.blurb}</p>}
      <form className="util-form" onSubmit={(e) => void submit(e)}>
        <input
          type="text"
          className="num"
          placeholder={card.placeholder}
          aria-label={card.label}
          autoComplete="off"
          spellCheck={false}
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
            setError(null);
          }}
        />
        <button type="submit" className="primary" disabled={!valid || busy}>
          <SearchIcon size={14} />
          {busy
            ? compact
              ? "Scanning…"
              : "Looking up…"
            : open
              ? "Open (free)"
              : free
                ? compact
                  ? "Scan (free)"
                  : "Look up (free)"
                : compact
                  ? "Scan"
                  : "Look up"}
        </button>
      </form>
      {value !== "" && !valid && <p className="muted small">That doesn&apos;t look like a Solana address.</p>}
      {free && free !== "open" && (
        <p className="util-free-note small" role="status">
          {freeNote(free, utility)}
        </p>
      )}
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
    </Wrap>
  );
}

/** The price beside a lookup form: its credits, or why the address in it is free. */
function CostPill({
  free,
  cost,
  daily,
}: {
  free: FreeReason | null;
  cost: number;
  daily: UtilitiesOverview["daily"] | undefined;
}) {
  if (free) return <span className="util-cost util-cost-free">{freeLabel(free)}</span>;
  return <span className="util-cost num">{costLabel(cost, daily)}</span>;
}

type Lookup = UtilitiesOverview["lookups"][number];

/** What a spend in the list paid for. */
const USED_FOR: Record<NonNullable<Lookup["utility"]>, string> = {
  token: "Token",
  wallet: "Wallet",
  "asyl-deposits": "Asyl exchange deposits",
  "asyl-bridges": "Asyl bridges",
};

/** A Utilities lookup, which its row can open or run again; Asyl's tools are run from Asyl. */
const isLookup = (u: Lookup["utility"]): u is "token" | "wallet" => u === "token" || u === "wallet";

/**
 * One lookup in a list: the coin's picture (or the address's first letters) and what it was.
 * `detail` replaces the default second line (kind · address · when).
 */
export function LookupWhat({ lookup: l, detail }: { lookup: Lookup; detail?: React.ReactNode }) {
  const subject = l.subject ?? "";
  const label = l.token ? tokenLabel(l.token) : shortAddress(subject);
  return (
    <>
      <TokenImage
        url={l.token?.imageUrl}
        mint={l.token?.mintAddress}
        size={64}
        className="avatar util-avatar"
        width={28}
        height={28}
        fallback={
          <span className="avatar placeholder util-avatar">{label.replace("$", "").slice(0, 2)}</span>
        }
      />
      <span className="util-what">
        <strong>{label}</strong>
        <span className="faint small num">
          {detail ?? (
            <>
              {USED_FOR[l.utility ?? "token"]} · {shortAddress(subject)} · {ago(new Date(l.at))}
            </>
          )}
        </span>
      </span>
    </>
  );
}

/** The wallet's recent lookups: open ones re-open free, older ones can be looked up again. */
function RecentLookups({
  data,
  onOpen,
  onPaid,
}: {
  data: UtilitiesOverview | null;
  onOpen: (utility: "token" | "wallet", subject: string) => void;
  onPaid: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lookups = data?.lookups ?? [];
  if (!data || lookups.length === 0) return null;

  const again = async (utility: "token" | "wallet", subject: string) => {
    setBusy(subject);
    setError(null);
    try {
      const card = LOOKUP_CARDS[utility];
      await post(card.path, { [card.field]: subject });
      onOpen(utility, subject);
      onPaid();
    } catch (e) {
      setError(lookupError(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="panel util-recent">
      <header className="section-head">
        <div>
          <span className="eyebrow">Recent</span>
          <h2>Your lookups</h2>
        </div>
      </header>
      <ul className="util-list">
        {lookups.map((l, i) => {
          const subject = l.subject ?? "";
          const u = l.utility;
          return (
            <li key={`${subject}-${l.at}-${i}`}>
              <LookupWhat lookup={l} />
              {isLookup(u) &&
                (l.open ? (
                  <button type="button" className="ghost small-btn" onClick={() => onOpen(u, subject)}>
                    Open
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ghost small-btn"
                    disabled={busy !== null}
                    onClick={() => void again(u, subject)}
                  >
                    {busy === subject
                      ? "Looking up…"
                      : l.free
                        ? `Look up again (${freeLabel(l.free)})`
                        : `Look up again (${plural(data.prices.cost[u], "credit")})`}
                  </button>
                ))}
            </li>
          );
        })}
      </ul>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      <p className="faint small">
        A lookup re-opens free for {data.reopenMinutes} minutes after you pay for it.
      </p>
    </section>
  );
}

/** A paid lookup in the feed's token modal, refreshed while it is open (its scan lands within a minute). */
/** How often a lookup's view is re-read while its scan lands, and after. */
const SCAN_POLL_MS = 5_000;
const VIEW_POLL_MS = 30_000;

export function UtilityTokenModal({
  mint,
  onClose,
  lookups,
}: {
  mint: string;
  onClose: () => void;
  /** The lookup list, for the coin's name and picture while its view loads. */
  lookups?: UtilitiesOverview["lookups"];
}) {
  const path = `/utilities/token/${encodeURIComponent(mint)}`;
  const [poll, setPoll] = useState(SCAN_POLL_MS);
  const polled = usePolling<UtilityTokenView>(path, poll);
  const { error, reload } = polled;
  // The previous coin's lookup stays in the poll until this mint's lands. Don't draw it.
  const data = viewForMint(mint, polled.data, polled.stale);
  // The first answer's token, kept so a later refresh never blanks the header.
  const [token] = useState(() => lookups?.find((l) => l.subject === mint)?.token ?? null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  // Every few seconds until the scan lands, then at the feed's own pace.
  useEffect(() => {
    if (data?.scan === "scanned") setPoll(VIEW_POLL_MS);
  }, [data?.scan]);

  // The modal opens at once: the coin's frame while its view loads, then the view in place. A
  // lookup that closed (its free window passed) or failed to load says so there, with a retry.
  // Drawn on the page itself, not inside whatever opened it: the utility panel goes inert when it
  // closes (a click elsewhere while a scan runs), which would leave the modal unclickable.
  return createPortal(
    <TokenModal
      card={data?.card ?? null}
      now={now}
      onClose={onClose}
      utility={data ? { apiBase: "/utilities/token", scan: data.scan, since: Date.parse(data.paidAt) } : null}
      opening={{ mint, token, error: data || polled.stale ? null : error, onRetry: reload }}
    />,
    document.body,
  );
}
