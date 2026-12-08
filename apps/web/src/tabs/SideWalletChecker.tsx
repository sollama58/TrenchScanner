import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import { cachedGet } from "../cache";
import { usePolling } from "../hooks";
import { ago, shortAddress } from "../format";
import { openWallet } from "../walletModal";
import { usePossibleSides } from "../possibleSides";
import { SideMatch } from "./SideMatch";
import { Skeleton } from "../components/Skeleton";
import { LoadingNote } from "../components/Loading";
import { WalletWebButton } from "../components/WalletWeb";
import { KolAvatar } from "../components/KolAvatar";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  InfoIcon,
  SearchIcon,
  ShieldIcon,
  TargetIcon,
  TransferIcon,
  UsersIcon,
  WalletIcon,
} from "../components/Icons";

export const SIDE_WINDOWS = ["24h", "7d", "30d"] as const;

/** GET /utilities/side-labels: every labeled side wallet, once, numbered under its KOL. */
export interface SideLabels {
  count: number;
  wallets: { wallet: string; name: string }[];
  /**
   * Every side of bwam_dev's (its labeled sides, then its listed 30d sides), none of them in
   * `wallets`, so the toggle off leaves them all out (absent from older API builds).
   */
  bwamDevSide?: { count: number; wallets: { wallet: string; name: string }[] };
}

/** The wallets the export copies: labeled sides, and optionally every side of bwam_dev's. */
export function sideLabelsForExport(labels: SideLabels, includeBwamDev: boolean): SideLabels {
  if (!includeBwamDev || !labels.bwamDevSide?.wallets.length) return labels;
  const extra = labels.bwamDevSide.wallets;
  return { ...labels, count: labels.count + extra.length, wallets: [...labels.wallets, ...extra] };
}

/** The export (user asks 2026-10-14): one WALLET_ADDRESS,KOL_N per line, copied to the clipboard. */
export function sideLabelsText(labels: SideLabels): string {
  return labels.wallets.map((w) => `${w.wallet},${w.name}\n`).join("");
}

/** The download the copy falls back to when the browser blocks the clipboard. */
function downloadSideLabels(labels: SideLabels) {
  const url = URL.createObjectURL(new Blob([sideLabelsText(labels)], { type: "text/plain" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `kol-side-wallets-${new Date().toISOString().slice(0, 10)}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
export type SideWindow = (typeof SIDE_WINDOWS)[number];

/** Mirrors SideWalletRules in core's wallets/sideWalletRules.ts: every cutoff the lists and labels use. */
export interface SideRules {
  gapMinutes: number;
  minShared: Record<SideWindow, number>;
  minPct: number;
  bot: { minCoins: number; minPct: number; days: number };
  likelyBot?: {
    minKols: number;
    minPct: number;
    minShared: number;
    window: SideWindow;
    loyalPct?: number;
    /** Labels for this many KOLs at once make a wallet a likely bot (absent from API builds before 2026-12-08). */
    labeledKols?: number;
  };
  /** minLoyalPct: the tier also asks this share of the wallet's own coins bought alongside the KOL. */
  tiers: { hours: number; minPct: number; minShared: number; minLoyalPct?: number }[];
  holdDays: number;
  /** Absent from API builds before 2026-12-03, which dropped every label for age. */
  highConfidenceMinShared?: number;
}

/** The cutoffs as of 2026-12-08, for an API build that doesn't send them yet. */
const DEFAULT_RULES: SideRules = {
  gapMinutes: 5,
  minShared: { "24h": 5, "7d": 15, "30d": 25 },
  minPct: 50,
  bot: { minCoins: 200, minPct: 50, days: 30 },
  likelyBot: { minKols: 4, minPct: 60, minShared: 50, window: "7d", loyalPct: 70, labeledKols: 3 },
  tiers: [
    { hours: 24, minPct: 100, minShared: 10 },
    { hours: 48, minPct: 90, minShared: 25 },
    { hours: 72, minPct: 80, minShared: 50 },
    { hours: 168, minPct: 70, minShared: 100 },
    { hours: 168, minPct: 65, minShared: 200 },
    { hours: 720, minPct: 70, minShared: 25, minLoyalPct: 50 },
  ],
  holdDays: 90,
};

/** Mirrors apps/api/src/routes/utilities.ts GET /utilities/side-wallets. */
interface SideLeaderboard {
  computedAt: string | null;
  gapMinutes: number;
  rules?: SideRules;
  kols: {
    wallet: string;
    name: string | null;
    twitter: string | null;
    /** Its X picture's path on the API; null or absent (older API builds) shows its letter. */
    avatar?: string | null;
    /** Another wallet of a KOL whose main wallet is set: that main wallet. Absent from older API builds. */
    knownSideOf?: { wallet: string; name: string | null } | null;
    coins: Record<SideWindow, number>;
    sides: Record<SideWindow, number>;
    /** Wallets labeled for it, whatever the window: its pinned list's count. Absent from older API builds. */
    flagged?: number;
  }[];
}

/** Mirrors apps/api/src/routes/utilities.ts GET /utilities/side-wallets/:wallet. */
export interface SideWallet {
  wallet: string;
  shared: number;
  pct: number;
  coins: number;
  gapSec: number;
  risk: { score: number; dumper: boolean; winner: boolean; sniper: boolean } | null;
}
interface KolSides {
  wallet: string;
  coins: Record<SideWindow, number>;
  sides: Record<SideWindow, SideWallet[]>;
  rules?: SideRules;
  /** Wallets taken off its lists as likely bots (absent from older API builds). */
  likelyBots?: string[];
  /** A Multi-Wallet-Bundle only (GET /utilities/bundle/:wallet): why there is none. */
  skipped?: "kol" | "bot" | null;
  /** The wallets labeled for it, or in a bundle that would be; pinned above the list. Absent from older API builds. */
  labeled?: SideLabel[];
  /** Each wallet's coin transfers with it, either way, per window. Absent from older API builds. */
  transfers?: Record<SideWindow, Record<string, number>>;
}

/**
 * A wallet labeled for the KOL (KolSideLabel in apps/api/src/possibleSides.ts), or one that would
 * be against a bundle's wallet (BundleLabel in apps/api/src/walletBundle.ts, which has no kind).
 */
export interface SideLabel {
  wallet: string;
  kind?: "known" | "funded" | "possible";
  /** % shared on the tier that earned it; 0 when transfers or funding alone did. */
  pct: number;
  /** The tier's span in hours. */
  hours?: number;
  /** Transfers with the KOL (or the bundle's wallet) that earned or helped earn it. */
  transfers?: number;
  /** The transfer tier's span, on a bundle label, when it differs from `hours`. */
  transferHours?: number;
}

/** One row of a list: a side wallet with its figures in the window (null when it isn't listed there), and its label when pinned. */
export interface SideItem {
  wallet: string;
  stats: SideWallet | null;
  label?: SideLabel;
}

/**
 * The labeled wallets pinned above the list whatever the window (user ask 2026-10-16), and the
 * list without them. Pinned: those listed in the window first, by % shared as the list has them,
 * then the rest in the API's order (Known Sides, funded, then strongest). Exported for tests.
 */
export function pinLabeled(
  list: readonly SideWallet[],
  labeled: readonly SideLabel[] = [],
): { pinned: SideItem[]; rest: SideWallet[] } {
  const byWallet = new Map(labeled.map((l) => [l.wallet, l]));
  const inList = new Set(list.map((s) => s.wallet));
  return {
    pinned: [
      ...list
        .filter((s) => byWallet.has(s.wallet))
        .map((s) => ({ wallet: s.wallet, stats: s, label: byWallet.get(s.wallet) })),
      ...labeled
        .filter((l) => !inList.has(l.wallet))
        .map((l) => ({ wallet: l.wallet, stats: null, label: l })),
    ],
    rest: list.filter((s) => !byWallet.has(s.wallet)),
  };
}

/** A pinned wallet's pill: the label it carries ("Labeled" in a bundle, which labels no one). Exported for tests. */
export function labelPill(l: SideLabel): string {
  if (l.kind === "known") return "Known Side";
  if (l.kind === "funded") return "KOL Funded Wallet";
  return l.kind === "possible" ? "Probable Side" : "Labeled";
}

/** What earned a pinned wallet its label, in words: "96% shared over 48h · 7 transfers". Exported for tests. */
export function labelBasis(l: SideLabel): string {
  if (l.kind === "known") return "One of the KOL's own wallets";
  if (l.kind === "funded") return "The KOL paid for its first SOL";
  const transferSpan = l.transferHours ?? (l.pct > 0 ? undefined : l.hours);
  return [
    l.pct > 0 ? `${Math.round(l.pct)}% shared${l.hours ? ` over ${l.hours}h` : ""}` : null,
    l.transfers
      ? `${plural(l.transfers, "transfer")}${transferSpan ? ` within ${transferSpan}h` : ""}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Side wallets shown in a dropdown; more open in a modal. */
const DROP_ROWS = 10;
/** Side wallets shown in the checker's detail pane before "Show all" opens the rest in place. */
const INLINE_ROWS = 25;
const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

/** "3 Flagged Wallets" (user ask 2026-10-16): the labeled wallets pinned above a list. Exported for tests. */
export const flaggedText = (n: number) => `${n.toLocaleString("en-US")} Flagged Wallet${n === 1 ? "" : "s"}`;

/** The count of labeled wallets beside a KOL's name and above its lists; none when there are none. */
function FlaggedPill({ count, title }: { count: number | undefined; title: string }) {
  if (!count) return null;
  return (
    <span className="pill side-flagged" title={title}>
      {flaggedText(count)}
    </span>
  );
}

/** "12s after", "2m 5s before", "same second". Exported for tests. */
export function gapText(sec: number): string {
  const s = Math.round(Math.abs(sec));
  if (s === 0) return "same second";
  const text = s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ""}`;
  return `${text} ${sec < 0 ? "before" : "after"}`;
}

/** "24h", "2 days", "3 days": a tier's span in words. */
const spanText = (hours: number) => (hours % 24 === 0 && hours > 24 ? `${hours / 24} days` : `${hours}h`);

/** The first letter or digit of a KOL's name, for its avatar. */
const initial = (name: string) => (name.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();

/** How the KOL list is ordered: the leaderboard's own order (coins bought), or by sides found. */
export type KolSort = "coins" | "possible" | "flagged";
const KOL_SORTS: { id: KolSort; label: string }[] = [
  { id: "coins", label: "Most active" },
  { id: "possible", label: "Most sides" },
  { id: "flagged", label: "Most flagged" },
];

/**
 * The KOLs in the order picked, each with its place in it. "coins" keeps the API's order (coins
 * bought in 30 days); the others sort by possible or flagged wallets, ties in the API's order.
 * Exported for tests.
 */
export function sortKols<K extends { sides: Record<SideWindow, number>; flagged?: number }>(
  kols: readonly K[],
  sort: KolSort,
): { k: K; rank: number }[] {
  const value = (k: K) => (sort === "possible" ? k.sides["30d"] : sort === "flagged" ? (k.flagged ?? 0) : 0);
  return kols
    .map((k, i) => ({ k, i }))
    .sort((a, b) => value(b.k) - value(a.k) || a.i - b.i)
    .map(({ k }, i) => ({ k, rank: i + 1 }));
}

/** "rules" shows how matching works; a KOL's wallet shows its side wallets; null the list alone on a phone. */
type SideView = "rules" | string | null;

/**
 * The Side Wallet Checker, free on the Utilities tab, in its tool modal (redesigned 2026-12-08,
 * user ask: large, restyled, good on phones). The KOLs we track, ranked by how many of our coins
 * they bought in the last 30 days, in a list beside a detail pane: picking one shows the wallets
 * that bought the most of the same coins within a few minutes of it, sorted by % shared in the
 * period picked. With no KOL picked the pane shows the cutoffs the lists and labels use and the
 * labels' export. On a phone the list fills the sheet and a KOL or the rules slide over it, with
 * a Back button; the list keeps its scroll underneath.
 */
export function SideWalletChecker() {
  const { data, error } = usePolling<SideLeaderboard>("/utilities/side-wallets", 600_000);
  const { data: labels } = usePolling<SideLabels>("/utilities/side-labels", 600_000);
  const [view, setView] = useState<SideView>(null);
  const [sort, setSort] = useState<KolSort>("coins");
  const [period, setPeriod] = useState<SideWindow>("30d");
  const [query, setQuery] = useState("");
  const detailRef = useRef<HTMLDivElement>(null);
  const kols = data?.kols ?? [];
  const rules = data?.rules ?? DEFAULT_RULES;
  const q = query.trim().toLowerCase().replace(/^@/, "");
  // A search shows every match, each at its own place in the order picked.
  const shown = sortKols(kols, sort).filter(
    ({ k }) =>
      !q || [k.name, k.twitter, k.wallet, k.knownSideOf?.name].some((v) => v?.toLowerCase().includes(q)),
  );
  const withSides = kols.filter((k) => k.sides["30d"] > 0).length;
  // The KOLs with a Known Side on the list: their own row says it is the main wallet.
  const mains = new Set(kols.flatMap((k) => (k.knownSideOf ? [k.knownSideOf.wallet] : [])));
  const listed = kols.reduce((n, k) => n + k.sides["30d"], 0);
  const selected = view && view !== "rules" ? kols.find((k) => k.wallet === view) : undefined;
  const pane = selected ? "kol" : view === "rules" ? "rules" : "none";

  // A new pick starts the pane at its top.
  useEffect(() => {
    detailRef.current?.scrollTo({ top: 0 });
  }, [view]);

  const stats = data && kols.length > 0 && (
    <div className="side-stats sw-stats">
      <div className="side-stat">
        <span className="side-stat-value num">
          {kols.filter((k) => !k.knownSideOf).length.toLocaleString("en-US")}
        </span>
        <span className="faint small">KOLs active in 30 days</span>
      </div>
      <div className="side-stat">
        <span className="side-stat-value num">{withSides.toLocaleString("en-US")}</span>
        <span className="faint small">with wallets listed</span>
      </div>
      <div className="side-stat">
        <span className="side-stat-value num">{listed.toLocaleString("en-US")}</span>
        <span className="faint small">wallets listed in 30 days</span>
      </div>
      <div className="side-stat side-stat-labeled">
        <span className="side-stat-value num">{labels ? labels.count.toLocaleString("en-US") : "—"}</span>
        <span className="faint small">labeled sides</span>
      </div>
    </div>
  );

  return (
    <section className="panel util-side sw" data-pane={pane}>
      {error && !data ? (
        <p className="error small">Couldn&apos;t load the KOLs: {error.message}</p>
      ) : !data ? (
        <Skeleton lines={6} />
      ) : (
        <div className="sw-panes">
          <div className="sw-list-pane">
            {stats}
            <div className="sw-tools">
              <label className="side-search">
                <SearchIcon size={14} />
                <input
                  type="search"
                  placeholder="Search KOLs"
                  aria-label="Search KOLs"
                  autoComplete="off"
                  spellCheck={false}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <button
                type="button"
                className={`ghost small-btn sw-rules-btn${pane === "rules" ? " on" : ""}`}
                aria-pressed={pane === "rules"}
                onClick={() => setView("rules")}
              >
                <InfoIcon size={14} /> How it works
              </button>
            </div>
            <div className="sw-sort">
              <span className="faint small">Sort</span>
              <div className="segmented small" role="tablist" aria-label="Sort KOLs">
                {KOL_SORTS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    role="tab"
                    aria-selected={s.id === sort}
                    className={s.id === sort ? "on" : ""}
                    onClick={() => setSort(s.id)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
            {kols.length === 0 ? (
              <p className="muted small sw-empty">
                No KOL has bought a tracked coin in the last 30 days yet. The list rebuilds every hour.
              </p>
            ) : (
              <ol className="sw-kols" aria-label="KOLs">
                {shown.map(({ k, rank }) => {
                  const name = kolDisplayName(k);
                  const side = k.knownSideOf ?? null;
                  const isMain = !side && mains.has(k.wallet);
                  const on = selected?.wallet === k.wallet;
                  return (
                    <li key={k.wallet}>
                      <button
                        type="button"
                        className={`sw-kol${on ? " on" : ""}`}
                        aria-current={on ? "true" : undefined}
                        onClick={() => setView(k.wallet)}
                      >
                        <span className={`side-rank num${rank <= 3 ? ` top top-${rank}` : ""}`}>{rank}</span>
                        <KolFace k={k} name={name} />
                        <span className="sw-kol-who">
                          <strong>{name}</strong>
                          <span className="faint small num">
                            {side ? "Known Side · " : isMain ? "Main wallet · " : ""}
                            {k.twitter ? `@${k.twitter}` : shortAddress(k.wallet)}
                          </span>
                        </span>
                        <span className="sw-kol-figs">
                          <span className="sw-kol-coins num">
                            <strong>{k.coins["30d"].toLocaleString("en-US")}</strong>
                            <span className="faint">coins</span>
                          </span>
                          <span className="sw-kol-sides small">
                            <span
                              className={k.sides["30d"] ? "sw-dot sw-dot-possible" : "faint"}
                              title="Possible side wallets listed over 30 days"
                            >
                              {k.sides["30d"].toLocaleString("en-US")} possible
                            </span>
                            <span
                              className={k.flagged ? "sw-dot sw-dot-flagged" : "faint"}
                              title="Wallets labeled for it (Known Sides, KOL Funded Wallets and Probable Sides), whatever the window"
                            >
                              {(k.flagged ?? 0).toLocaleString("en-US")} flagged
                            </span>
                          </span>
                        </span>
                        <ChevronRightIcon size={16} className="sw-kol-go" />
                      </button>
                    </li>
                  );
                })}
              </ol>
            )}
            {q && shown.length === 0 && (
              <p className="muted small side-none">No KOL matches “{query.trim()}”.</p>
            )}
            <p className="faint small side-foot">
              Counts are coins whose trades we read, over 30 days. Updated {ago(data.computedAt)}.
            </p>
          </div>
          <div className="sw-detail" ref={detailRef}>
            <button type="button" className="ghost small-btn sw-back" onClick={() => setView(null)}>
              <ChevronLeftIcon size={15} /> All KOLs
            </button>
            {selected ? (
              <KolDetail
                key={selected.wallet}
                k={selected}
                name={kolDisplayName(selected)}
                isMain={!selected.knownSideOf && mains.has(selected.wallet)}
                period={period}
                setPeriod={setPeriod}
              />
            ) : (
              <div className="sw-how">
                <h3 className="sw-how-title">How matching works</h3>
                <p className="muted small">
                  KOLs are ranked by how many of our tracked coins they bought in the last 30 days. Pick one
                  to see the wallets that bought the same coins within {rules.gapMinutes} minutes of it, by
                  the share of the KOL&apos;s coins they were in.
                </p>
                <SideRulesCard rules={rules} labels={labels} />
                <SideDisclaimer />
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** A KOL's name as the list shows it: a Known Side reads as one, not as a second entry of the same KOL. */
function kolDisplayName(k: SideLeaderboard["kols"][number]): string {
  const side = k.knownSideOf ?? null;
  return side
    ? `${side.name ?? k.name ?? shortAddress(side.wallet)} Known Side`
    : (k.name ?? shortAddress(k.wallet));
}

/** Its X picture, or its first letter on a colored disc. */
function KolFace({ k, name, size }: { k: SideLeaderboard["kols"][number]; name: string; size?: "lg" }) {
  const cls = `side-avatar${size === "lg" ? " sw-face-lg" : ""}`;
  return (
    <KolAvatar
      src={k.avatar}
      className={`${cls} side-avatar-pic`}
      fallback={
        <span className={cls} aria-hidden="true">
          {initial(name)}
        </span>
      }
    />
  );
}

/** The warning every list of side wallets carries: matched on timing alone. */
function SideDisclaimer() {
  return (
    <p className="side-note small" role="note">
      These are probable side wallets, matched only by buying the same coins at about the same time. None is
      confirmed to belong to the KOL: a wallet here may be a copy trader, a friend, a bot or chance. Not
      financial advice.
    </p>
  );
}

/** One KOL in the detail pane: who it is, its counts, its profile and web, then its side wallets. */
function KolDetail({
  k,
  name,
  isMain,
  period,
  setPeriod,
}: {
  k: SideLeaderboard["kols"][number];
  name: string;
  isMain: boolean;
  period: SideWindow;
  setPeriod: (w: SideWindow) => void;
}) {
  const side = k.knownSideOf ?? null;
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(k.wallet).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  };
  const figs: { label: string; value: number; tone?: string; title?: string }[] = [
    ...SIDE_WINDOWS.map((w) => ({
      label: `Coins ${w}`,
      value: k.coins[w],
      title: `Tracked coins it bought in ${w}`,
    })),
    {
      label: "Possible 30d",
      value: k.sides["30d"],
      tone: "possible",
      title: "Wallets listed for it over 30 days",
    },
    {
      label: "Flagged",
      value: k.flagged ?? 0,
      tone: "flagged",
      title:
        "Wallets labeled for it (Known Sides, KOL Funded Wallets and Probable Sides), whatever the window",
    },
  ];
  return (
    <div className="sw-kol-detail">
      <header className="sw-kol-head">
        <KolFace k={k} name={name} size="lg" />
        <div className="sw-kol-id">
          <h3>{name}</h3>
          <span className="faint small num">
            {side ? `Main wallet ${shortAddress(side.wallet)} · ` : isMain ? "Main wallet · " : ""}
            {k.twitter && (
              <>
                <a
                  href={`https://x.com/${encodeURIComponent(k.twitter)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  @{k.twitter}
                </a>
                {" · "}
              </>
            )}
            <button type="button" className="link num sw-copy" onClick={copy} title={`Copy ${k.wallet}`}>
              {shortAddress(k.wallet)} {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
            </button>
          </span>
        </div>
        <span className="sw-kol-acts">
          <button type="button" className="ghost small-btn" onClick={() => openWallet(k.wallet)}>
            <WalletIcon size={14} /> Profile
          </button>
          <WalletWebButton wallet={k.wallet} name={name} className="ghost small-btn side-web-btn">
            Wallet web
          </WalletWebButton>
        </span>
      </header>
      <dl className="sw-figs">
        {figs.map((f) => (
          <div key={f.label} className={`sw-fig${f.tone ? ` sw-fig-${f.tone}` : ""}`} title={f.title}>
            <dt>{f.label}</dt>
            <dd className="num">{f.value.toLocaleString("en-US")}</dd>
          </div>
        ))}
      </dl>
      <SideWallets kol={k.wallet} kolName={name} period={period} setPeriod={setPeriod} inline />
      <SideDisclaimer />
    </div>
  );
}

/** The cutoffs a wallet must meet to be listed, to carry the label, and to be left out. */
/**
 * The Export button (user asks 2026-10-14/15): copies the labels as one address,KOL_N per line,
 * downloading them when the browser blocks the clipboard. The checker's Labeled sides box and a
 * KOL's wallet modal both use it.
 */
export function SideLabelsExport({
  labels,
  includeBwamDev = false,
}: {
  labels: SideLabels | null | undefined;
  includeBwamDev?: boolean;
}) {
  const [copied, setCopied] = useState<"copied" | "downloaded" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const exportLabels = labels ? sideLabelsForExport(labels, includeBwamDev) : null;
  const copy = async (l: SideLabels) => {
    let done: "copied" | "downloaded" = "copied";
    try {
      await navigator.clipboard.writeText(sideLabelsText(l));
    } catch {
      downloadSideLabels(l);
      done = "downloaded";
    }
    setCopied(done);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), 2500);
  };
  return (
    <button
      type="button"
      className="ghost small-btn side-export"
      disabled={!exportLabels || exportLabels.count === 0}
      onClick={() => exportLabels && void copy(exportLabels)}
    >
      {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}{" "}
      {copied === "copied"
        ? `Copied ${plural(exportLabels?.count ?? 0, "wallet")}`
        : copied === "downloaded"
          ? "Clipboard blocked: downloaded"
          : "Export"}
    </button>
  );
}

function SideRulesCard({ rules, labels }: { rules: SideRules; labels: SideLabels | null | undefined }) {
  const [includeBwamDev, setIncludeBwamDev] = useState(false);
  const bwamCount = labels?.bwamDevSide?.count;
  return (
    <div className="side-rules" aria-label="Match rules">
      <div className="side-rule">
        <h3>
          <UsersIcon size={14} /> Listed
        </h3>
        <div className="side-chips">
          {SIDE_WINDOWS.map((w) => (
            <span key={w} className="side-chip">
              <span className="faint">{w}</span>
              <strong className="num">{rules.minShared[w]}+ coins</strong>
            </span>
          ))}
        </div>
        <p className="faint small">
          Bought within {rules.gapMinutes} minutes of the KOL, on at least {rules.minPct}% of its coins in the
          window. A wallet listed for 24h is listed for 7d and 30d too, and one listed for 7d for 30d.
        </p>
      </div>
      <div className="side-rule side-rule-label">
        <h3>
          <TargetIcon size={14} /> Probable Side label
        </h3>
        <ul className="side-tiers">
          {rules.tiers.map((t) => (
            <li key={`${t.hours}-${t.minShared}`}>
              <strong className="num">{t.minPct === 100 ? "All" : `${t.minPct}%+`}</strong>
              <span className="num">{t.minShared}+ coins</span>
              <span className="faint num">{spanText(t.hours)}</span>
              {t.minLoyalPct != null && (
                <span className="side-tier-loyal faint small">
                  and {t.minLoyalPct}%+ of its own coins bought alongside the KOL
                </span>
              )}
            </li>
          ))}
        </ul>
        <p className="faint small">
          Any one tier. Shown on the wallet and the bubble map for {rules.holdDays} days after it last
          qualifies
          {rules.highConfidenceMinShared != null
            ? `, and for good once it shares ${rules.highConfidenceMinShared}+ coins or a transfer tier ties it to the KOL`
            : ""}
          . A wallet the KOL funded is labeled KOL Funded Wallet whatever its trades.
        </p>
      </div>
      <div className="side-rule">
        <h3>
          <ShieldIcon size={14} /> Left out
        </h3>
        <p className="small">
          <strong>Bots:</strong> {rules.bot.minCoins}+ coins and over {rules.bot.minPct}% of every tracked
          coin in {rules.bot.days} days.
        </p>
        {rules.likelyBot && (
          <p className="small">
            <strong>Probable bots:</strong> over {rules.likelyBot.minShared} coins at over{" "}
            {rules.likelyBot.minPct}% with each of {rules.likelyBot.minKols}+ KOLs in {rules.likelyBot.window}
            {rules.likelyBot.loyalPct
              ? `, unless ${rules.likelyBot.loyalPct}%+ of its own coins were bought alongside one of them`
              : ""}
            .
          </p>
        )}
        {rules.likelyBot?.labeledKols != null && (
          <p className="small">
            <strong>Labeled for many KOLs:</strong> a wallet holding Probable Side labels for{" "}
            {rules.likelyBot.labeledKols}+ KOLs at once loses them all as a probable bot.
          </p>
        )}
        <p className="faint small">Other KOLs and known exchange wallets.</p>
      </div>
      <div className="side-rule side-rule-export">
        <h3>
          <WalletIcon size={14} /> Labeled sides
        </h3>
        <strong className="side-stat-value num">{labels ? labels.count.toLocaleString("en-US") : "—"}</strong>
        <p className="faint small">
          High-confidence (Probable Side), Known and KOL Funded wallets, each once under its KOL. Export
          copies them as one address,KOL_N per line.
        </p>
        {bwamCount != null && (
          <label className="side-export-toggle">
            <button
              type="button"
              role="switch"
              aria-checked={includeBwamDev}
              className={`switch${includeBwamDev ? " on" : ""}`}
              onClick={() => setIncludeBwamDev((on) => !on)}
            >
              <span className="switch-track">
                <span className="switch-thumb" />
              </span>
            </button>
            <span className="small">Include BWAM sides? ({bwamCount.toLocaleString("en-US")})</span>
          </label>
        )}
        <SideLabelsExport labels={labels} includeBwamDev={includeBwamDev} />
      </div>
    </div>
  );
}

/**
 * One KOL's top ten side wallets in the period picked, and the rest in a modal: the leaderboard's
 * dropdown, and the KOL's own wallet modal (KolSideWallets below).
 */
function SideWallets({
  kol,
  kolName,
  period,
  setPeriod,
  bundle = false,
  inline = false,
}: {
  kol: string;
  kolName: string;
  period: SideWindow;
  setPeriod: (w: SideWindow) => void;
  /** Any other wallet's Multi-Wallet-Bundle, read on demand, in place of a KOL's stored lists. */
  bundle?: boolean;
  /** The checker's detail pane: room for every wallet, so "Show all" opens them in place, not in a modal. */
  inline?: boolean;
}) {
  const [data, setData] = useState<KolSides | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    // A bundle shares one read with the labeled-wallets card at the top of the modal.
    (bundle ? bundleRead<KolSides>(kol) : api<KolSides>(`/utilities/side-wallets/${encodeURIComponent(kol)}`))
      .then((d) => live && setData(d))
      .catch((e: unknown) => {
        if (!live) return;
        // Not on the leaderboard: no tracked coin in the last 30 days, or the list hasn't rebuilt yet.
        if (e instanceof ApiError && e.status === 404) setMissing(true);
        else setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
  }, [kol, bundle, attempt]);

  const rules = data?.rules ?? DEFAULT_RULES;
  const list = data?.sides[period] ?? [];
  const coins = data?.coins[period] ?? 0;
  const { pinned, rest } = pinLabeled(list, data?.labeled);
  const transfers = data?.transfers?.[period];
  const rows = { kol, kolName, period, coins, transfers, bundle };
  return (
    <div className={`side-drop${inline ? " side-drop-inline" : ""}`}>
      <div className="side-drop-head">
        <span className="small">
          Top wallets sharing {kolName}&apos;s trades, by % shared
          <span className="faint">
            {" "}
            · {rules.minShared[period]}+ coins and {rules.minPct}%+ to list
          </span>
        </span>
        <div className="segmented small" role="tablist" aria-label="Window">
          {SIDE_WINDOWS.map((w) => (
            <button
              key={w}
              type="button"
              role="tab"
              aria-selected={w === period}
              className={w === period ? "on" : ""}
              onClick={() => setPeriod(w)}
            >
              {w}
            </button>
          ))}
        </div>
      </div>
      {missing ? (
        <p className="muted small">
          No side wallets listed yet: the list covers KOLs that bought a tracked coin in the last 30 days.
        </p>
      ) : data?.skipped === "bot" ? (
        <p className="muted small side-empty">
          No bundle read: this wallet itself reads as a bot (marked by hand, strongly matched with{" "}
          {rules.likelyBot?.minKols ?? 4}+ KOLs, or in over {rules.bot.minPct}% of every tracked coin).
        </p>
      ) : error ? (
        <p className="error small">
          Couldn&apos;t load its {bundle ? "bundle" : "side wallets"}: {error}{" "}
          <button type="button" className="link" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </p>
      ) : !data ? (
        <div className="side-loading" aria-busy="true">
          <LoadingNote slow={`Still matching: a wallet with many coins takes longer.`} slowAfterMs={6000}>
            {bundle
              ? "Matching its trades against every wallet in the coins we track…"
              : "Loading its side wallets…"}
          </LoadingNote>
          <ol className="side-skel" aria-hidden="true">
            {Array.from({ length: 4 }, (_, i) => (
              <li key={i}>
                <span className="skeleton skel-value" style={{ width: `${34 - i * 4}%` }} />
                <span className="skeleton skel-value" style={{ width: "2.6em", marginLeft: "auto" }} />
                <span className="skeleton skel-value" style={{ width: "4em" }} />
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <>
          {/* Labeled wallets first, whatever the window (user ask 2026-10-16), then a rule, then the list. */}
          {pinned.length > 0 && (
            <>
              {/* The labeled wallets as a bubble map, tied by what labeled each (user ask 2026-10-16). */}
              <div className="side-web-bar small">
                <span>
                  <TargetIcon size={13} />
                  <span>
                    <FlaggedPill
                      count={pinned.length}
                      title={
                        bundle
                          ? "Wallets that would qualify for a label against it"
                          : "Wallets labeled for it, pinned above the list whatever the window"
                      }
                    />
                    {bundle ? " would be labeled" : ""}
                  </span>
                </span>
                <WalletWebButton wallet={kol} name={kolName} className="ghost small-btn side-web-btn">
                  Wallet web
                </WalletWebButton>
              </div>
              <SideRows {...rows} items={pinned} pinned />
            </>
          )}
          {rest.length === 0 ? (
            <p className="muted small side-empty">
              {coins === 0
                ? `No tracked coins in the last ${period}.`
                : list.length > 0
                  ? `No other wallet shared ${rules.minShared[period]} or more of its coins in the last ${period}.`
                  : `No wallet shared ${rules.minShared[period]} or more of its ${plural(coins, "coin")} (and ${rules.minPct}% or more) in the last ${period}.`}
            </p>
          ) : (
            <SideRows
              {...rows}
              items={(inline && showAll ? rest : rest.slice(0, inline ? INLINE_ROWS : DROP_ROWS)).map(asItem)}
            />
          )}
          {rest.length > (inline ? INLINE_ROWS : DROP_ROWS) && !(inline && showAll) && (
            <button type="button" className="ghost small-btn side-all" onClick={() => setShowAll(true)}>
              Show all {rest.length} wallets
            </button>
          )}
        </>
      )}
      {data && (data.likelyBots?.length ?? 0) > 0 && (
        <p className="faint small side-hidden-bots">
          {plural(data.likelyBots!.length, "probable bot")} hidden: {bundle ? "marked as bots or " : ""}
          strongly matched with {rules.likelyBot?.minKols ?? 4}+ KOLs, which fits a copy-trade bot more than a
          side wallet.
        </p>
      )}
      {showAll && !inline && (
        <SideWalletsModal
          rows={rows}
          pinned={pinned}
          rest={rest}
          rules={rules}
          onClose={() => setShowAll(false)}
        />
      )}
    </div>
  );
}

/** Every listed side wallet for one KOL and window, in a native modal (a sheet on phones). */
function SideWalletsModal({
  rows,
  pinned,
  rest,
  rules,
  onClose,
}: {
  rows: Omit<SideRowsProps, "items" | "pinned" | "onOpen">;
  pinned: SideItem[];
  rest: SideWallet[];
  rules: SideRules;
  onClose: () => void;
}) {
  const { kolName, period, coins } = rows;
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="about-modal sheet-modal side-modal"
      aria-labelledby="side-modal-title"
      onClose={(e) => {
        // Only this dialog's own close: a nested dialog's close bubbles up through React.
        if (e.target === e.currentTarget) onClose();
      }}
      // A click on the backdrop lands on the dialog element itself; clicks inside land on its content.
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="about-body">
        <header className="about-head">
          <h2 id="side-modal-title">
            {kolName}&apos;s probable side wallets · {period}
          </h2>
          <button type="button" className="ghost icon-btn" onClick={onClose} aria-label="Close">
            <CloseIcon size={16} />
          </button>
        </header>
        <p className="muted small">
          All {rest.length} wallets that shared at least {rules.minShared[period]} of its{" "}
          {plural(coins, "coin")} and {rules.minPct}% or more, by % shared
          {pinned.length > 0 ? `, below the ${plural(pinned.length, "labeled wallet")}` : ""}. Not confirmed
          side wallets: matched on timing only.
        </p>
        {/* The wallet modal opens over the page, so this one closes first. */}
        {pinned.length > 0 && <SideRows {...rows} items={pinned} pinned onOpen={onClose} />}
        <SideRows {...rows} items={rest.map(asItem)} onOpen={onClose} />
      </div>
    </dialog>
  );
}

const asItem = (s: SideWallet): SideItem => ({ wallet: s.wallet, stats: s });

interface SideRowsProps {
  kol: string;
  kolName: string;
  period: SideWindow;
  items: SideItem[];
  coins: number;
  /** Each wallet's coin transfers with the KOL in the window. */
  transfers?: Record<string, number>;
  /** A Multi-Wallet-Bundle's list: its pinned wallets would qualify for a label, they carry none. */
  bundle?: boolean;
  /** The labeled wallets above the rule (user ask 2026-10-16): ranked by none, each with its label. */
  pinned?: boolean;
  onOpen?: () => void;
}

/**
 * Side wallet rows: address (opens the wallet modal), % shared bar, coins, timing, transfers and
 * labels. A row opens the coins it bought with the KOL, leg by leg, and the coins moved between
 * them (SideMatch). A pinned wallet not listed in the window shows what labeled it instead.
 */
function SideRows({ kol, kolName, period, items, coins, transfers, bundle, pinned, onOpen }: SideRowsProps) {
  const labels = usePossibleSides(pinned ? [] : items.map((s) => s.wallet));
  const [open, setOpen] = useState<string | null>(null);
  return (
    <ol
      className={`side-sides${pinned ? " side-pinned" : ""}`}
      aria-label={pinned ? "Labeled wallets" : undefined}
    >
      {items.map(({ wallet, stats: s, label: pin }, i) => {
        const label = pin ? null : labels[wallet]?.find((p) => p.kolWallet === kol);
        const moved = transfers?.[wallet] ?? 0;
        const isOpen = open === wallet;
        const toggle = () => setOpen(isOpen ? null : wallet);
        return (
          <li
            key={wallet}
            className={[pin || label ? "labeled" : "", isOpen ? "open" : ""].join(" ").trim() || undefined}
            // The row opens and closes its trades; the address, the toggle and the open panel itself don't.
            onClick={(e) => {
              if (!(e.target as HTMLElement).closest("button, a, .sm-body")) toggle();
            }}
          >
            {pin ? (
              <span className="side-rank side-pin" title={bundle ? "Would qualify for a label" : "Labeled"}>
                <TargetIcon size={12} />
              </span>
            ) : (
              <span className="side-rank num faint">{i + 1}</span>
            )}
            <button
              type="button"
              className="link side-wallet num"
              title={`Open ${wallet}`}
              onClick={() => {
                onOpen?.();
                openWallet(wallet);
              }}
            >
              {shortAddress(wallet)}
            </button>
            <span className="side-bar" aria-hidden="true">
              {s && <span style={{ width: `${Math.min(100, s.pct)}%` }} />}
            </span>
            <span className={`side-pct num${s && s.pct >= 90 ? " strong" : s ? "" : " faint"}`}>
              {s ? `${s.pct.toFixed(s.pct >= 10 ? 0 : 1)}%` : "—"}
            </span>
            <span className="side-meta faint small num">
              {s ? (
                <>
                  <span title="Coins it bought with the KOL, of the KOL's coins in the window">
                    {s.shared}/{coins} coins
                  </span>
                  <span title="Median time from the KOL's buy to its own">· {gapText(s.gapSec)}</span>
                  <span title="Every tracked coin it bought in the window">· {s.coins} total</span>
                </>
              ) : (
                <>
                  {pin && labelBasis(pin) && <span>{labelBasis(pin)}</span>}
                  <span>
                    {pin && labelBasis(pin) ? "· " : ""}not listed in {period}
                  </span>
                </>
              )}
            </span>
            <span className="side-tags">
              {pin ? (
                <span
                  className={`pill side-label${pin.kind === "funded" || pin.kind === "known" ? " side-funded" : ""}`}
                  title={
                    bundle
                      ? `Would qualify for a Probable Side label against this wallet: ${labelBasis(pin)}`
                      : labelBasis(pin)
                  }
                >
                  <TargetIcon size={11} /> {labelPill(pin)}
                </span>
              ) : label?.funded ? (
                <span
                  className="pill side-label side-funded"
                  title="The KOL paid for this wallet's first SOL"
                >
                  <TargetIcon size={11} /> KOL Funded Wallet
                </span>
              ) : (
                label && (
                  <span
                    className="pill side-label"
                    title={`Met a Probable Side tier: ${Math.round(label.pct)}% of the KOL's coins over ${label.hours ?? 24} hours`}
                  >
                    <TargetIcon size={11} /> Probable Side
                  </span>
                )
              )}
              {moved > 0 && (
                <span
                  className="pill side-transfers"
                  title={`Times it moved a coin to or from ${kolName} in the last ${period}`}
                >
                  <TransferIcon size={11} /> {plural(moved, "transfer")}
                </span>
              )}
              {s?.risk?.winner && (
                <span
                  className="pill"
                  title="Winner: 60%+ of the alerted coins it bought doubled. Presence only, not a buy signal."
                >
                  Winner
                </span>
              )}
              {s?.risk?.dumper && <span className="pill pill-warn">Dumper</span>}
              {s?.risk?.sniper && <span className="pill">Sniper</span>}
            </span>
            <button
              type="button"
              className="ghost small-btn side-trades-btn"
              aria-expanded={isOpen}
              onClick={toggle}
            >
              {isOpen
                ? "Hide trades"
                : s
                  ? `Compare ${s.shared} trades${moved > 0 ? ` and ${plural(moved, "transfer")}` : ""}`
                  : moved > 0
                    ? `See ${plural(moved, "transfer")}`
                    : "Compare trades"}
              <ChevronDownIcon size={13} className="side-chevron" />
            </button>
            {isOpen && (
              <SideMatch kol={kol} kolName={kolName} side={wallet} period={period} onOpen={onOpen} />
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** GET /utilities/bundle/:wallet, shared by the modal's bundle card and section (the API caches a day). */
export function bundleRead<T>(wallet: string): Promise<T> {
  return cachedGet<T>(`/utilities/bundle/${encodeURIComponent(wallet)}`, 10 * 60_000);
}

/**
 * Any other wallet's Multi-Wallet-Bundle in its wallet modal (user ask 2026-10-15): the same
 * matching as a KOL's list, read when the modal opens. Kept apart from the KOL side wallets: it
 * labels no one and never reaches the bubble map.
 */
export function WalletBundle({ wallet }: { wallet: string }) {
  const [period, setPeriod] = useState<SideWindow>("30d");
  return (
    <section className="sage-card wm-section wm-sides">
      <h4>Multi-Wallet-Bundle</h4>
      <p className="faint small wm-note">
        Wallets that bought the same coins within minutes of it. Not confirmed to be one person&apos;s
        wallets: a wallet here may be a copy trader, a friend, a bot or chance.
      </p>
      <SideWallets kol={wallet} kolName={shortAddress(wallet)} period={period} setPeriod={setPeriod} bundle />
    </section>
  );
}

/**
 * A KOL's probable side wallets in its own wallet modal (user ask 2026-10-14): the leaderboard's
 * dropdown for that one wallet, with the same disclaimer.
 */
export function KolSideWallets({ wallet, kolName }: { wallet: string; kolName: string }) {
  const [period, setPeriod] = useState<SideWindow>("30d");
  return (
    <section className="sage-card wm-section wm-sides">
      <h4>Probable side wallets</h4>
      <p className="faint small wm-note">
        Wallets that bought the same coins within minutes of it. Not confirmed to belong to it: a wallet here
        may be a copy trader, a friend, a bot or chance.
      </p>
      <SideWallets kol={wallet} kolName={kolName} period={period} setPeriod={setPeriod} />
    </section>
  );
}
