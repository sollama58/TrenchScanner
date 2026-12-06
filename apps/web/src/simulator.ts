/**
 * The #simulator page's pure parts (tabs/SimulatorTab.tsx): where a knob sits among the coins the
 * model was fitted on, the colour of that place, its value in words, and the share link that
 * carries the knobs moved.
 *
 * A knob is set by percentile, 0th to 100th of the training coins that have a value (owner ask
 * 2026-12-05), so moving any knob feels the same whatever its unit; the API is sent the value at
 * that percentile. The link carries percentiles, not values, so it still reads the same kind of
 * coin after the hourly refit has moved the values a little.
 */

/** Mirrors apps/api/src/routes/coinSim.ts GET /coin-sim. */
export interface SimKnob {
  knob: string;
  label: string;
  unit: string;
  group: string | null;
  /** Share of the training coins with a value. */
  filled: number;
  /** The value at each whole percentile, 0th to 100th. */
  pcts: number[];
  /** The generic coin's value: the median, or null where most coins have none (unknown). */
  value: number | null;
}

export interface SimSummary {
  model: {
    trainedAt: string;
    rows: number;
    windowFrom: string;
    windowTo: string;
    baseWinPct: number;
    baseStopPct: number;
    withPath: number;
  } | null;
  knobs?: SimKnob[];
  groups?: { group: string; label: string }[];
}

export interface SimBandPoint {
  sec: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

export interface SimPeak {
  p10: number;
  p50: number;
  p90: number;
}

/** Mirrors apps/api/src/routes/coinSim.ts GET /coin-sim/generic. */
export interface SimReading {
  trainedAt: string;
  settings: Record<string, number>;
  bags: { group: string; pct: number }[];
  preBuyers: number | null;
  untouched: {
    winPct: number | null;
    stopPct: number | null;
    peak: SimPeak;
    lookalikes: { winShare: number; stopShare: number; band: SimBandPoint[] };
  };
  withKnobs: {
    winPct: number | null;
    stopPct: number | null;
    peak: SimPeak;
    lookalikes: {
      coins: number;
      winShare: number;
      stopShare: number;
      withPath: number;
      band: SimBandPoint[];
      peak: SimPeak | null;
      traded: { group: string; solIn: number; solOut: number; boughtShare: number }[];
    };
  };
}

/** Where a percentile sits: the middle fifth, the next bands out, or the outer quarters. */
export type SimZone = "mid" | "near" | "edge";

/** 0-25th and 75-100th red, 25-40th and 60-75th yellow, 40-60th green (owner ask 2026-12-05). */
export function simZone(p: number): SimZone {
  if (p < 25 || p > 75) return "edge";
  if (p < 40 || p > 60) return "near";
  return "mid";
}

export const ZONE_WORD: Record<SimZone, string> = {
  mid: "typical",
  near: "less common",
  edge: "rare",
};

/** Where a percentile sits, in words a reader can say back: "higher than 62% of coins". */
export function placeWords(p: number): string {
  const v = Math.round(p);
  if (v <= 0) return "lowest we've seen";
  if (v >= 100) return "highest we've seen";
  return `higher than ${v}% of coins`;
}

/**
 * Each knob's name in plain words and what its tooltip says: what it measures, then why it can
 * matter (user ask 2026-12-05: "the language for the sliders is confusing, use more understandable
 * language and have tooltips"). Knobs not listed keep the API's label.
 */
export const KNOB_COPY: Record<string, { label: string; help: string }> = {
  simBag_web: {
    label: "Coordinated wallet groups",
    help: "How much of the supply is held by groups of wallets that keep buying and selling the same coins within seconds of each other. A big share means a few coordinated players can push the price up, or dump it, together.",
  },
  simBag_webCreatorTied: {
    label: "Coordinated groups tied to the creator",
    help: "How much is held by coordinated wallet groups that include a wallet which has launched coins itself. These groups often sit close to the dev and can exit together early.",
  },
  simBag_fastBot: {
    label: "Fast trading bots",
    help: "How much is held by bot-like wallets that buy within the first minute and trade many coins. They add early volume, but usually sell within a minute or so.",
  },
  simBag_newWallet: {
    label: "Brand-new wallets",
    help: "How much is held by wallets with no trading history we've seen. They can be genuine newcomers or fresh wallets someone made to hide who is buying.",
  },
  simBag_regular: {
    label: "Everyday traders",
    help: "How much is held by wallets with ordinary, steady trading habits: they buy a few minutes in and hold a little longer. More of them usually means a broader, more natural crowd.",
  },
  simBag_thin: {
    label: "Barely-used wallets",
    help: "How much is held by wallets that have traded only 1 to 4 coins. Too little history to say how they behave, and sometimes throwaway wallets.",
  },
  simBag_launchSniper: {
    label: "Launch snipers",
    help: "How much is held by wallets that buy in the first few seconds after launch and usually sell within seconds. A big share often means selling into the first pump.",
  },
  simBag_quickFlipper: {
    label: "Quick flippers",
    help: "How much is held by wallets that usually sell within about a minute of buying. Expect selling pressure soon after they get in.",
  },
  simBag_singleShot: {
    label: "One-and-done traders",
    help: "How much is held by wallets that typically buy a coin once and sell it once, then move on. They rarely add to a position.",
  },
  devBuySupplyPct: {
    label: "Creator's own buy at launch",
    help: "How much of the supply the coin's creator bought at launch. A big dev bag is a lot of supply one wallet can sell at any time.",
  },
  bundledSupplyPct: {
    label: "Bought in bundles",
    help: "How much of the supply was bought in bundles: several wallets buying together in the same moment, often the same person spread across wallets.",
  },
  top10HolderPct: {
    label: "Held by the top 10 wallets",
    help: "How much of the supply the ten largest holders own. Higher means more concentrated, so a few sellers can move the price a lot.",
  },
  holderCount: {
    label: "Number of holders",
    help: "How many wallets hold the coin at the moment of the read. More holders usually means wider interest.",
  },
  blockZeroHeldPct: {
    label: "Held by first-block buyers",
    help: "How much is still held by wallets that bought in the very first block after launch, before anyone could react. Usually snipers or insiders.",
  },
  linkedCreatorPct: {
    label: "Held by wallets linked to the creator",
    help: "How much is held by wallets with on-chain links to the creator, such as being funded by the same wallet. A large share can be the dev's supply in disguise.",
  },
  kolTopHolderPct: {
    label: "Held by known callers (KOLs)",
    help: "How much is held by known influencer and caller wallets (KOLs) among the top holders. Their followers watch them, so they can bring buyers, and they can also sell on them.",
  },
  kolFirstBuyers: {
    label: "KOLs among the first buyers",
    help: "How many known caller wallets (KOLs) were among the coin's earliest buyers.",
  },
  kolRecentBuyers: {
    label: "KOLs buying right now",
    help: "How many known caller wallets (KOLs) bought in the minutes before the read. Fresh KOL buying can pull in their followers.",
  },
  nsReferentConf: {
    label: "Clear real-world reference",
    help: "How sure TokenSage is that the coin refers to something real (a person, event, meme or product) rather than a random name. 0 is no idea, 1 is certain. Unknown on most coins until you set it.",
  },
  nsXFit: {
    label: "X account matches the coin",
    help: "How well the coin's linked X (Twitter) account actually fits the coin: 1 is clearly its own account, 0 is unrelated or borrowed. Unknown on most coins until you set it.",
  },
  nsTrendScore: {
    label: "Theme is trending",
    help: "How hot the coin's theme is right now across X and recent launches, from 0 (quiet) to 1 (everywhere). Unknown on most coins until you set it.",
  },
  nsHeatCoins: {
    label: "Other coins on the same theme",
    help: "How many other coins launched recently on the same theme. A few can mean a hot narrative; many can mean the theme is crowded with copycats.",
  },
  mcapUsd: {
    label: "Market cap when read",
    help: "The coin's market cap at the moment of the read, in US dollars. Smaller coins have more room to double, and more room to fall.",
  },
};

/** Where a percentile sits, short, for the share image: "top 18%", "bottom 12%", "median". */
export function shortPlace(p: number): string {
  const v = Math.round(p);
  if (v <= 0) return "lowest seen";
  if (v >= 100) return "highest seen";
  if (v === 50) return "median";
  return v > 50 ? `top ${100 - v}%` : `bottom ${v}%`;
}

/** A knob's name to show. */
export const knobLabel = (k: { knob: string; label: string }) => KNOB_COPY[k.knob]?.label ?? k.label;

/** The value at a whole percentile (clamped to 0..100). */
export function valueAt(pcts: readonly number[], p: number): number {
  const i = Math.max(0, Math.min(100, Math.round(p)));
  return pcts[i] ?? pcts[pcts.length - 1] ?? 0;
}

/**
 * The percentile a value sits at. A value many coins share (a count of 0 on most of them) spans a
 * run of percentiles: the 50th when the run holds it (the generic coin is the median), else the
 * run's middle. A value between two percentiles takes the nearer.
 */
export function pctOf(pcts: readonly number[], value: number): number {
  if (pcts.length === 0) return 50;
  let first = -1;
  let last = -1;
  pcts.forEach((v, i) => {
    if (Math.abs(v - value) <= 1e-9 * Math.max(1, Math.abs(value))) {
      if (first < 0) first = i;
      last = i;
    }
  });
  if (first >= 0) return first <= 50 && last >= 50 ? 50 : Math.round((first + last) / 2);
  let best = 0;
  pcts.forEach((v, i) => {
    if (Math.abs(v - value) < Math.abs(pcts[best]! - value)) best = i;
  });
  return best;
}

/** "1st", "2nd", "3rd", "11th", "62nd". */
export function ordinal(n: number): string {
  const v = Math.round(n);
  const t = v % 100;
  if (t >= 11 && t <= 13) return `${v}th`;
  return `${v}${["th", "st", "nd", "rd"][v % 10] ?? "th"}`;
}

const compactUsd = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1e9) return `$${(v / 1e9).toFixed(a >= 1e10 ? 0 : 1)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (a >= 1e3) return `$${(v / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K`;
  return `$${Math.round(v)}`;
};

/** A knob's value in its unit: "12.4%", "$31K", "184", "0.62". */
export function fmtKnob(v: number | null, unit: string): string {
  if (v === null || !Number.isFinite(v)) return "unknown";
  if (unit === "USD") return compactUsd(v);
  if (unit === "% of supply") return `${Number(v.toFixed(Math.abs(v) >= 10 ? 1 : 2))}%`;
  if (unit === "0 to 1") return v.toFixed(2);
  if (Number.isInteger(v)) return v.toLocaleString("en-US");
  return Number(v.toFixed(Math.abs(v) >= 10 ? 1 : 2)).toLocaleString("en-US");
}

/** The page's sections, in order: which knobs each holds (the rest go under "Other"). */
export const KNOB_SECTIONS: { id: string; title: string; note: string; match: (k: SimKnob) => boolean }[] = [
  {
    id: "bags",
    title: "Who holds the coin",
    note: "The share of the supply each kind of wallet holds when the coin is read. Moving one also changes how many wallets of that kind are in.",
    match: (k) => k.group !== null,
  },
  {
    id: "launch",
    title: "Launch and holders",
    note: "How the coin launched, how spread out its holders are and how big it is.",
    match: (k) =>
      [
        "devBuySupplyPct",
        "bundledSupplyPct",
        "top10HolderPct",
        "holderCount",
        "blockZeroHeldPct",
        "linkedCreatorPct",
        "mcapUsd",
      ].includes(k.knob),
  },
  {
    id: "kols",
    title: "Influencers (KOLs)",
    note: "Known callers and influencer wallets on the coin.",
    match: (k) => k.knob.startsWith("kol"),
  },
  {
    id: "story",
    title: "Story and hype",
    note: "TokenSage's read of what the coin is about and how hot that is. Most coins have no read, so these start unknown.",
    match: (k) => k.knob.startsWith("ns"),
  },
];

/** The knobs of each section, in the API's order; a section with none is left out. */
export function knobSections(knobs: readonly SimKnob[]) {
  const used = new Set<string>();
  const out = KNOB_SECTIONS.map((s) => {
    const list = knobs.filter((k) => !used.has(k.knob) && s.match(k));
    list.forEach((k) => used.add(k.knob));
    return { ...s, knobs: list };
  });
  const rest = knobs.filter((k) => !used.has(k.knob));
  if (rest.length > 0) out.push({ id: "other", title: "Other", note: "", match: () => true, knobs: rest });
  return out.filter((s) => s.knobs.length > 0);
}

/** Where each knob starts: the generic coin's percentile, or null when it starts unknown. */
export function startPcts(knobs: readonly SimKnob[]): Record<string, number | null> {
  return Object.fromEntries(knobs.map((k) => [k.knob, k.value === null ? null : pctOf(k.pcts, k.value)]));
}

/** The API's `set` for the knobs moved: knob:value at each one's percentile, in a stable order. */
export function settingsQuery(knobs: readonly SimKnob[], moved: Readonly<Record<string, number>>): string {
  return knobs
    .filter((k) => moved[k.knob] !== undefined)
    .map((k) => `${k.knob}:${valueAt(k.pcts, moved[k.knob]!)}`)
    .join(",");
}

const HASH_RE = /^#?simulator(?:\?(.*))?$/;

/** The knobs a #simulator link carries: `#simulator?k=knob.62,knob.8`, percentiles 0 to 100. */
export function parseSimHash(hash: string): Record<string, number> {
  const m = HASH_RE.exec(hash);
  if (!m?.[1]) return {};
  const k = new URLSearchParams(m[1]).get("k") ?? "";
  const out: Record<string, number> = {};
  for (const part of k.split(",")) {
    const [knob, raw, extra] = part.split(".");
    const p = Number(raw);
    if (!knob || !/^[A-Za-z0-9_]{1,40}$/.test(knob) || raw === undefined || raw === "" || extra !== undefined)
      continue;
    if (!Number.isInteger(p) || p < 0 || p > 100) continue;
    out[knob] = p;
  }
  return out;
}

/** The #simulator hash for the knobs moved (just `#simulator` with none). */
export function simHash(moved: Readonly<Record<string, number>>): string {
  const parts = Object.keys(moved)
    .sort()
    .map((k) => `${k}.${moved[k]}`);
  return parts.length > 0 ? `#simulator?k=${parts.join(",")}` : "#simulator";
}

/** Only the knobs this model has, at a percentile, and not where the knob already starts. */
export function cleanMoved(
  knobs: readonly SimKnob[],
  moved: Readonly<Record<string, number>>,
): Record<string, number> {
  const start = startPcts(knobs);
  const out: Record<string, number> = {};
  for (const k of knobs) {
    const p = moved[k.knob];
    if (p === undefined || start[k.knob] === p) continue;
    out[k.knob] = p;
  }
  return out;
}

/** Points to "+3.1 pts" / "-0.4 pts" / "no change". */
export function deltaPts(now: number | null, before: number | null): string | null {
  if (now === null || before === null) return null;
  const d = Math.round((now - before) * 10) / 10;
  if (d === 0) return "no change";
  return `${d > 0 ? "+" : "-"}${Math.abs(d).toFixed(1)} pts`;
}

/** A path multiple: "1.34x". */
export const mult = (v: number | null | undefined) =>
  v === null || v === undefined ? "–" : `${v >= 10 ? v.toFixed(0) : v.toFixed(2)}x`;

/** Seconds since the decision: "4:30". */
export const clock = (sec: number) =>
  `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, "0")}`;

/**
 * The chart's y range in log space: from just under the band's lowest 10th percentile to just over
 * its highest 90th, always showing 1x, the -50% stop and the 2x, and never past 0.2x or 12x.
 */
export function yDomain(bands: readonly (readonly SimBandPoint[])[]): { lo: number; hi: number } {
  let min = 0.45;
  let max = 2.2;
  for (const b of bands)
    for (const p of b) {
      min = Math.min(min, p.p10);
      max = Math.max(max, p.p90);
    }
  return { lo: Math.max(0.2, min * 0.9), hi: Math.min(12, max * 1.12) };
}

/** Log-scale ticks inside the range, from a fixed ladder. */
export function yTicks(lo: number, hi: number): number[] {
  return [0.25, 0.5, 1, 2, 3, 5, 10].filter((t) => t >= lo && t <= hi);
}

/**
 * A smooth line through the points (a Catmull-Rom spline as cubic Béziers), so the cloud and the
 * median read as one shape rather than 90 steps. `tension` 0 is straight segments.
 */
export function smoothPath(pts: readonly [number, number][], tension = 0.5, move = true): string {
  if (pts.length === 0) return "";
  const f = (n: number) => Number(n.toFixed(2));
  let d = `${move ? "M" : "L"}${f(pts[0]![0])},${f(pts[0]![1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[i + 2] ?? p2;
    const c1x = p1[0] + ((p2[0] - p0[0]) / 6) * tension * 2;
    const c1y = p1[1] + ((p2[1] - p0[1]) / 6) * tension * 2;
    const c2x = p2[0] - ((p3[0] - p1[0]) / 6) * tension * 2;
    const c2y = p2[1] - ((p3[1] - p1[1]) / 6) * tension * 2;
    d += ` C${f(c1x)},${f(c1y)} ${f(c2x)},${f(c2y)} ${f(p2[0])},${f(p2[1])}`;
  }
  return d;
}

/** A closed band between an upper and a lower line, both left to right. */
export function bandPath(upper: readonly [number, number][], lower: readonly [number, number][]): string {
  if (upper.length === 0) return "";
  const back = [...lower].reverse();
  return `${smoothPath(upper)} ${smoothPath(back, 0.5, false)} Z`;
}
