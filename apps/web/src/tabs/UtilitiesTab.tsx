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
  CloseIcon,
  EditIcon,
  EyeIcon,
  FlameIcon,
  LighthouseIcon,
  RocketIcon,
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
import { onUtilityTool, takeUtilityTool } from "../utilityTool";
import { CoinScene, NewPairsScene, SidesScene, SmallScene, WalletScene } from "../components/UtilityScenes";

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

/** New Pairs is a tab of its own since 2026-12-11 (user ask); its Utilities tile opens it there. */
function goToNewPairs() {
  window.location.hash = "newpairs";
  window.scrollTo({ top: 0 });
}

/**
 * The Utilities tab: lookups paid for with Burn Credits, which a wallet earns by burning
 * $ASDFASDFA (100 per credit unless an admin changes it). A credit is taken only once a lookup
 * succeeds, and a lookup can be re-opened free for an hour.
 * Behind the subscription, like every other tab: credits pay for each lookup on top of it.
 *
 * The balance and burning for more stay on the page; every other tool is a tile that opens it in
 * its own modal (user pick 2026-12-08, mock-up E "Bento hero", which replaced the 2026-10-17 rail
 * of jump links): the four main tools as large animated tiles, the rest as illustrated cards.
 */
export function UtilitiesTab({ walletAddress }: { walletAddress: string }) {
  const { data, error, reload } = usePolling<UtilitiesOverview>("/utilities", 60_000);
  const [openMint, setOpenMint] = useState<string | null>(null);
  const [tool, setToolState] = useState<ToolId | null>(null);
  // New Pairs moved out of its modal into a tab of its own (user ask 2026-12-11): its tile, and an
  // ask for it from elsewhere, go there instead.
  const setTool = (t: ToolId | null) => (t === "newpairs" ? goToNewPairs() : setToolState(t));
  // A tool asked for from the Utility pullout ("Manage labels"), before or after this tab mounted.
  useEffect(() => {
    const take = () => {
      const asked = takeUtilityTool();
      if (asked === "newpairs") goToNewPairs();
      else if (asked && TOOL_IDS.includes(asked as ToolId)) setToolState(asked as ToolId);
    };
    take();
    return onUtilityTool(take);
  }, []);

  const cost = (utility: "token" | "wallet") => (
    <UtilCost>{plural(data?.prices.cost[utility] ?? 1, "credit")}</UtilCost>
  );

  return (
    <div className="utilities">
      <header className="util-intro">
        <span className="eyebrow">
          <ToolsIcon size={13} /> Utilities
        </span>
        <h1>Tools for every coin and wallet</h1>
        <p className="muted">
          Pick a tool to open it. Lookups cost Burn Credits, which you get by burning {SYMBOL} from this
          wallet. A credit is only taken once the lookup works, you can re-open it free for an hour, and coins
          and wallets TrenchScanner already tracks are free. Subscribers also get 5 free credits a day, used
          before their balance. Every other tool is free.
        </p>
      </header>

      <CreditsPanel walletAddress={walletAddress} data={data} error={error} onCredited={reload} />

      <h2 className="util-group">
        Main tools <span>Lookups, side wallets and launches</span>
      </h2>
      <div className="util-bento">
        <UtilTile
          tool="token"
          onOpen={setTool}
          className="util-tile-hero"
          cost={cost("token")}
          note="Free if TrenchScanner already tracks it"
          prompt="Paste a contract address"
        >
          <CoinScene />
        </UtilTile>
        <UtilTile
          tool="wallet"
          onOpen={setTool}
          className="util-tile-wide"
          cost={cost("wallet")}
          note="Free for your own wallet and ones we track"
          prompt="Paste a wallet address"
          side={<WalletScene />}
        />
        <UtilTile tool="sides" onOpen={setTool} cost={<UtilCost free>Free</UtilCost>}>
          <SidesScene />
        </UtilTile>
        <UtilTile tool="newpairs" onOpen={setTool} cost={<UtilCost free>Free</UtilCost>}>
          <NewPairsScene />
        </UtilTile>
      </div>

      <h2 className="util-group">
        More tools <span>Free unless marked</span>
      </h2>
      <div className="util-cards">
        {MORE_TOOLS.map((t) => (
          <UtilCard
            key={t}
            tool={t}
            onOpen={setTool}
            cost={
              t === "labels" ? (
                <UtilCost pro>Free · Pro Mode</UtilCost>
              ) : t === "recent" ? (
                <UtilCost free>Free re-opens</UtilCost>
              ) : (
                <UtilCost free>Free</UtilCost>
              )
            }
          />
        ))}
      </div>

      {tool && (
        <ToolModal tool={tool} onClose={() => setTool(null)}>
          {tool === "token" && (
            <LookupCard utility="token" data={data} onOpened={(mint) => (setOpenMint(mint), reload())} />
          )}
          {tool === "wallet" && (
            <LookupCard utility="wallet" data={data} onOpened={(wallet) => (openWallet(wallet), reload())} />
          )}
          {tool === "sides" && <SideWalletChecker />}
          {tool === "watchlist" && (
            <section className="panel util-watchlist">
              <p className="faint small">
                Up to {WATCHLIST_CAP} tokens, shown on the Live tab&apos;s market bar. Star them on any card
                or add them here, and put them in the order you want. Free.
              </p>
              <WatchlistManager />
            </section>
          )}
          {tool === "watch" && <WalletsToWatch />}
          {tool === "labels" && <TrackedWalletsPanel upsell />}
          {tool === "recent" && (
            <RecentLookups
              data={data}
              onOpen={(utility, subject) =>
                utility === "wallet" ? openWallet(subject) : setOpenMint(subject)
              }
              onPaid={reload}
            />
          )}
        </ToolModal>
      )}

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

/** Each tool behind a tile: the modal it opens. The coin simulator is a page of its own instead. */
const TOOL_IDS = ["token", "wallet", "sides", "newpairs", "watchlist", "watch", "labels", "recent"] as const;
type ToolId = (typeof TOOL_IDS)[number];
type CardTool = "lighthouse" | "sim" | "watchlist" | "watch" | "labels" | "recent";
/** The cards that open a page of their own rather than a modal. */
type PageTool = "lighthouse" | "sim";
const TOOL_PAGES: Record<PageTool, string> = { lighthouse: "#lighthouse", sim: "#simulator" };

/** The illustrated cards under the main tools, in order. */
const MORE_TOOLS: CardTool[] = ["lighthouse", "sim", "watchlist", "watch", "labels", "recent"];

/** What each tile says: its name, icon and a line on what it does. */
const TOOL_INFO: Record<
  ToolId | PageTool,
  { title: string; blurb: string; Icon: (p: IconProps) => React.ReactElement }
> = {
  token: {
    title: "Coin lookup",
    blurb:
      "Any coin in the feed's full view: its chart, holders, safety checks, flagged wallets and TokenSage's read.",
    Icon: ChartIcon,
  },
  wallet: {
    title: "Wallet lookup",
    blurb:
      "Any wallet's full profile: what it holds, who funded it, its risk score and how it traded the coins we track.",
    Icon: WalletIcon,
  },
  sides: {
    title: "Side Wallet Checker",
    blurb: "Who trades alongside the KOLs: the wallets that bought the same coins within minutes of them.",
    Icon: UsersIcon,
  },
  newpairs: {
    title: "New Pairs",
    blurb:
      "Fresh graduations to a real pool, best first, with rugs, fake holder books and copycats left out.",
    Icon: RocketIcon,
  },
  lighthouse: {
    title: "Market Lighthouse",
    blurb: "How the coins we screen are doing across the market, what is running hot and its trends.",
    Icon: LighthouseIcon,
  },
  sim: {
    title: "Coin simulator",
    blurb:
      "Build a coin, move its knobs and read its odds of a 2x before the stop against similar real coins.",
    Icon: SlidersIcon,
  },
  watchlist: {
    title: "Watchlist",
    blurb: `Up to ${WATCHLIST_CAP} tokens on the Live tab's market bar, in the order you choose.`,
    Icon: StarIcon,
  },
  watch: {
    title: "Wallets to watch",
    blurb: "How the KOLs and our winner wallets trade: how their coins did and what they made.",
    Icon: EyeIcon,
  },
  labels: {
    title: "Wallet labels",
    blurb: "Name up to 25 wallets your way. They show like KOLs, for you alone.",
    Icon: EditIcon,
  },
  recent: {
    title: "Your lookups",
    blurb: "Every coin and wallet you paid to look up. Each re-opens free for an hour.",
    Icon: ClockIcon,
  },
};

/** A tile's price: credits in ember, free in mint, Pro Mode in violet. */
function UtilCost({ children, free, pro }: { children: React.ReactNode; free?: boolean; pro?: boolean }) {
  return (
    <span className={`util-tag${free ? " util-tag-free" : pro ? " util-tag-pro" : ""}`}>
      {!free && !pro && <FlameIcon size={12} />}
      {children}
    </span>
  );
}

/** One of the four large tiles: name, price, a line on it, its scene, and for a lookup a prompt. */
function UtilTile({
  tool,
  onOpen,
  cost,
  note,
  prompt,
  side,
  className = "",
  children,
}: {
  tool: ToolId;
  onOpen: (t: ToolId) => void;
  cost: React.ReactNode;
  note?: string;
  prompt?: string;
  side?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  const { title, blurb, Icon } = TOOL_INFO[tool];
  return (
    <button type="button" className={`util-tile ${className}`} onClick={() => onOpen(tool)}>
      <span className="util-tile-body">
        <span className="util-tile-text">
          <span className="util-tile-head">
            <span className="util-tile-name">
              <Icon size={20} />
              <strong>{title}</strong>
            </span>
            {cost}
          </span>
          <span className="util-tile-blurb">{blurb}</span>
          {note && <span className="util-tile-note">{note}</span>}
        </span>
        {side}
      </span>
      {children && <span className="util-tile-scene">{children}</span>}
      {prompt && (
        <span className="util-tile-prompt num">
          <SearchIcon size={15} />
          {prompt}
          <i aria-hidden="true" />
        </span>
      )}
    </button>
  );
}

/** One illustrated card: a scene on top, its name, a line on it and its price. */
function UtilCard({
  tool,
  onOpen,
  cost,
}: {
  tool: CardTool;
  onOpen: (t: ToolId) => void;
  cost: React.ReactNode;
}) {
  const { title, blurb, Icon } = TOOL_INFO[tool];
  const inner = (
    <>
      <span className="util-card-scene">
        <SmallScene kind={tool} />
      </span>
      <span className="util-card-body">
        <span className="util-card-name">
          <Icon size={16} />
          <strong>{title}</strong>
        </span>
        <span className="util-tile-blurb">{blurb}</span>
        {cost}
      </span>
    </>
  );
  // The simulator (#simulator, user ask 2026-12-05) and the Lighthouse (#lighthouse, out of the tab
  // bar since 2026-12-09) are pages of their own, so their cards are links.
  if (tool === "sim" || tool === "lighthouse")
    return (
      <a
        className={`util-ill util-ill-${tool}`}
        href={TOOL_PAGES[tool]}
        onClick={() => window.scrollTo({ top: 0 })}
      >
        {inner}
      </a>
    );
  return (
    <button type="button" className="util-ill" onClick={() => onOpen(tool)}>
      {inner}
    </button>
  );
}

/**
 * How big a tool's modal opens (user ask 2026-12-08: the tools were cut off in a thin modal, they
 * can take most of the screen). A lookup is a single field; the lists open wide and as tall as their
 * rows; the Side Wallet Checker, New Pairs and Wallets to watch fill the screen, the checker with
 * its own scrolling panes.
 */
const TOOL_SIZE: Record<ToolId, "lookup" | "wide" | "full"> = {
  token: "lookup",
  wallet: "lookup",
  sides: "full",
  newpairs: "full",
  watch: "full",
  watchlist: "wide",
  labels: "wide",
  recent: "wide",
};

/**
 * A tool in a native modal dialog, like the site's other popups: a centered panel on desktop, a
 * sheet from the bottom on a phone. Its head stays put and the tool scrolls under it. A coin or
 * wallet a tool opens (TokenModal, WalletModal) is a modal dialog of its own, so it stacks on top
 * and closing it comes back to the tool.
 */
function ToolModal({
  tool,
  onClose,
  children,
}: {
  tool: ToolId;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { title, blurb, Icon } = TOOL_INFO[tool];
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    // A lookup's address field takes the typing straight away.
    dialog?.querySelector<HTMLInputElement>(".util-form input")?.focus();
  }, []);
  const size = TOOL_SIZE[tool];
  return (
    <dialog
      ref={ref}
      className={`about-modal sheet-modal util-modal util-modal-${size}`}
      aria-labelledby="util-modal-title"
      onClose={(e) => {
        // Only this dialog's own close: a nested dialog's close bubbles up through React.
        if (e.target === e.currentTarget) onClose();
      }}
      // A click on the backdrop lands on the dialog element itself; clicks inside land on its content.
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="about-body util-modal-frame">
        <header className="about-head util-modal-head">
          <span className="util-modal-icon" aria-hidden="true">
            <Icon size={18} />
          </span>
          <div className="util-modal-heading">
            <h2 id="util-modal-title" className="util-modal-title">
              {title}
            </h2>
            {size !== "lookup" && <p className="faint small util-modal-blurb">{blurb}</p>}
          </div>
          <button className="ghost icon-btn" onClick={onClose} aria-label="Close">
            <CloseIcon size={16} />
          </button>
        </header>
        <div className={`util-modal-scroll${tool === "sides" ? " util-modal-panes" : ""}`}>{children}</div>
      </div>
    </dialog>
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
  if (!data) return <Skeleton lines={3} />;
  if (lookups.length === 0)
    return (
      <p className="muted small">
        No lookups yet. A coin or wallet you look up shows here, and re-opens free for {data.reopenMinutes}{" "}
        minutes.
      </p>
    );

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
