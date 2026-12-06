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
    /** The 4x and 10x tiers' base rates; null until a fit has their heads (absent on older APIs). */
    baseTierPct?: Partial<Record<SimTier, number | null>>;
    withPath: number;
  } | null;
  knobs?: SimKnob[];
  groups?: { group: string; label: string }[];
  /** The bags of the groups that aren't knobs, and the most all the groups may hold together. */
  fixedBagPct?: number;
  maxSupplyPct?: number;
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

/** The higher win tiers beside the 2x: a clean 4x within 30 minutes, a clean 10x within the hour. */
export type SimTier = "4x" | "10x";
export const TIER_WINDOW: Record<"2x" | SimTier, string> = {
  "2x": "15 min",
  "4x": "30 min",
  "10x": "1 hour",
};

/** Mirrors apps/api/src/routes/coinSim.ts GET /coin-sim/generic. */
export interface SimReading {
  trainedAt: string;
  settings: Record<string, number>;
  bags: { group: string; pct: number }[];
  preBuyers: number | null;
  untouched: {
    winPct: number | null;
    stopPct: number | null;
    tiers?: Partial<Record<SimTier, number | null>>;
    peak: SimPeak;
    lookalikes: { winShare: number; stopShare: number; band: SimBandPoint[] };
  };
  withKnobs: {
    winPct: number | null;
    stopPct: number | null;
    tiers?: Partial<Record<SimTier, number | null>>;
    peak: SimPeak;
    lookalikes: {
      coins: number;
      winShare: number;
      stopShare: number;
      tierShare?: Partial<Record<SimTier, number | null>>;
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
    label: "Coordinated groups with a coin launcher",
    help: "How much is held by coordinated wallet groups (as above) where at least one wallet has launched a coin of its own in the last month. It is not a link to this coin's creator, and most coins have none: for wallets tied to this coin's dev, see the dev buy, bundles and creator-linked knobs.",
  },
  simBag_fastBot: {
    label: "Fast, very active traders",
    help: "How much is held by wallets that trade a lot (about 33 coins a month), get in about 40 seconds after launch with larger buys and usually sell within a minute. Some are bots, many are people trading fast with trading tools. They are the biggest money in early trading.",
  },
  simBag_newWallet: {
    label: "Brand-new wallets",
    help: "How much is held by wallets with no trading history we've seen. They can be genuine newcomers or fresh wallets someone made to hide who is buying.",
  },
  simBag_regular: {
    label: "Slower everyday traders",
    help: "How much is held by wallets with ordinary habits: smaller buys, usually about 4 minutes after launch, held a little longer. The coin is read about 1.5 minutes after launch, so most of them haven't arrived yet and this share is usually small. Fast, very active traders are counted separately.",
  },
  simBag_launchSniper: {
    label: "Habitual launch snipers",
    help: "How much is held by wallets whose habit, across many coins, is to buy in the first few seconds after launch and sell within seconds. A big share often means selling into the first pump. Block 0 snipers below counts the wallets that actually bought in this coin's launch block.",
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
    label: "Block 0 snipers",
    help: "How much of the supply is still held by wallets that bought in the launch block itself (block 0), before anyone could react. Usually snipers or insiders. They overlap the groups above, so this share is not part of the supply total.",
  },
  linkedCreatorPct: {
    label: "Held by wallets linked to the creator",
    help: "How much the top holders hold when the creator, or the wallet that funded the creator, paid for them, or the coin or SOL reached them from such a wallet. It only catches those direct trails, so most coins read 0% even when the dev is likely behind more of the supply. The dev's own buy and bundled buys are separate knobs.",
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

/**
 * A knob's name cut to a word or two, for the share image's chips (user ask 2026-12-06: "just
 * show the simplified shortened name of what was changed and the % the user set").
 */
export const KNOB_SHORT: Record<string, string> = {
  simBag_web: "Wallet groups",
  simBag_webCreatorTied: "Launcher groups",
  simBag_fastBot: "Active traders",
  simBag_newWallet: "New wallets",
  simBag_regular: "Everyday traders",
  simBag_launchSniper: "Snipers",
  devBuySupplyPct: "Dev buy",
  bundledSupplyPct: "Bundled",
  top10HolderPct: "Top 10",
  holderCount: "Holders",
  blockZeroHeldPct: "Block 0 snipers",
  linkedCreatorPct: "Creator-linked",
  kolTopHolderPct: "KOL holdings",
  kolFirstBuyers: "KOL first buyers",
  kolRecentBuyers: "KOLs buying",
  nsReferentConf: "Real-world reference",
  nsXFit: "X match",
  nsTrendScore: "Trend",
  nsHeatCoins: "Same-theme coins",
  mcapUsd: "Market cap",
};

/** A knob's short name for the share image, falling back to its plain label. */
export const knobShort = (k: { knob: string; label: string }) => KNOB_SHORT[k.knob] ?? knobLabel(k);

/**
 * The value at a percentile, 0 to 100 (clamped). A fraction lands between its two whole
 * percentiles (user ask 2026-12-06: finer control than whole percentiles), straight between them.
 */
export function valueAt(pcts: readonly number[], p: number): number {
  if (pcts.length === 0) return 0;
  const c = Math.max(0, Math.min(100, Number.isFinite(p) ? p : 50));
  const i = Math.floor(c);
  const a = pcts[i] ?? pcts[pcts.length - 1]!;
  const b = pcts[Math.min(100, i + 1)] ?? a;
  return a + (b - a) * (c - i);
}

/** True when every percentile is a whole number: a count, read and typed in whole numbers. */
export const wholeKnob = (pcts: readonly number[]) => pcts.every((v) => Number.isInteger(v));

/** A knob's value at a percentile, whole on a count, to 4 decimals otherwise, inside its range. */
export function knobValue(pcts: readonly number[], p: number): number {
  const v = valueAt(pcts, p);
  const lo = pcts[0] ?? v;
  const hi = pcts[pcts.length - 1] ?? v;
  const r = wholeKnob(pcts) ? Math.round(v) : Math.round(v * 10_000) / 10_000;
  return Math.min(hi, Math.max(lo, r));
}

/** Percentiles carry two decimals: the slider's and the link's finest step. */
export const roundPct = (p: number) => Math.round(Math.max(0, Math.min(100, p)) * 100) / 100;

/**
 * The percentile a typed value sits at, to two decimals: where it falls between the two whole
 * percentiles around it. A value many coins share keeps pctOf's place (the median when it holds it).
 */
export function pctForValue(pcts: readonly number[], value: number): number {
  if (pcts.length === 0) return 50;
  if (value <= pcts[0]!) return 0;
  if (value >= pcts[pcts.length - 1]!) return 100;
  if (pcts.some((v) => Math.abs(v - value) <= 1e-9 * Math.max(1, Math.abs(value)))) return pctOf(pcts, value);
  for (let i = 0; i < pcts.length - 1; i++) {
    const a = pcts[i]!;
    const b = pcts[i + 1]!;
    if (value > a && value < b) return roundPct(i + (value - a) / (b - a));
  }
  return pctOf(pcts, value);
}

/**
 * A value typed into a knob's box, made safe (user ask 2026-12-06: "safe and sanitized inputs,
 * down to 0.00"): only digits and one decimal point, at most two decimals (whole on a count), a
 * K / M / B suffix on a dollar knob, nothing longer than 16 characters, and kept inside the knob's
 * range. Commas, spaces and a leading $ or trailing % are let go. Null for anything else.
 */
export function parseKnobInput(
  raw: string,
  k: { unit: string; pcts: readonly number[] },
): { value: number; clamped: boolean } | null {
  if (typeof raw !== "string" || raw.length > 16) return null;
  let t = raw.trim().replace(/[\s,]/g, "");
  if (k.unit === "USD") t = t.replace(/^\$/, "");
  if (k.unit === "% of supply") t = t.replace(/%$/, "");
  let scale = 1;
  if (k.unit === "USD") {
    const m = /^(.*?)([kKmMbB])$/.exec(t);
    if (m) {
      t = m[1]!;
      scale = { k: 1e3, m: 1e6, b: 1e9 }[m[2]!.toLowerCase() as "k" | "m" | "b"];
    }
  }
  const whole = wholeKnob(k.pcts) && scale === 1;
  if (!(whole ? /^\d{1,12}$/ : /^(\d{1,12}(\.\d{0,2})?|\.\d{1,2})$/).test(t)) return null;
  let value = Number(t) * scale;
  if (!Number.isFinite(value)) return null;
  value = wholeKnob(k.pcts) ? Math.round(value) : Math.round(value * 100) / 100;
  const lo = k.pcts[0] ?? value;
  const hi = k.pcts[k.pcts.length - 1] ?? value;
  const clamped = Math.min(hi, Math.max(lo, value));
  return { value: clamped, clamped: clamped !== value };
}

/** A value as it goes in a knob's box: plain digits, up to two decimals, no unit. */
export function inputText(v: number | null, pcts: readonly number[]): string {
  if (v === null || !Number.isFinite(v)) return "";
  if (wholeKnob(pcts)) return String(Math.round(v));
  return String(Math.round(v * 100) / 100);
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

export const compactUsd = (v: number) => {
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
    note: "The share of the coin's total supply each kind of wallet holds when it is read, typically 1.5 minutes after launch. Much of a young coin's supply is still unsold, so these shares are small and don't add up to 100%. Moving one also changes how many wallets of that kind are in.",
    // Block 0 snipers sit with the holders (owner ask 2026-12-06) though they are a trait, not a
    // group: they overlap the groups, so they stay out of the supply total.
    match: (k) => k.group !== null || k.knob === "blockZeroHeldPct",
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
    .map((k) => `${k.knob}:${knobValue(k.pcts, moved[k.knob]!)}`)
    .join(",");
}

const HASH_RE = /^#?simulator(?:\?(.*))?$/;

/**
 * The knobs a #simulator link carries: `#simulator?k=knob.62,knob.8_25`, percentiles 0 to 100 with
 * up to two decimals ("_" for the point).
 */
export function parseSimHash(hash: string): Record<string, number> {
  const m = HASH_RE.exec(hash);
  if (!m?.[1]) return {};
  const k = new URLSearchParams(m[1]).get("k") ?? "";
  const out: Record<string, number> = {};
  for (const part of k.split(",")) {
    const [knob, raw, extra] = part.split(".");
    // The link writes a fraction's point as "_" (the "." already parts knob from percentile).
    const p = Number((raw ?? "").replace("_", "."));
    if (!knob || !/^[A-Za-z0-9_]{1,40}$/.test(knob) || raw === undefined || raw === "" || extra !== undefined)
      continue;
    // Whole percentiles, or with up to two decimals (a typed value lands between two).
    if (!/^\d{1,3}$/.test(raw) && !/^\d{1,3}_\d{1,2}$/.test(raw)) continue;
    if (!Number.isFinite(p) || p < 0 || p > 100) continue;
    out[knob] = p;
  }
  return out;
}

/** The #simulator hash for the knobs moved (just `#simulator` with none). */
export function simHash(moved: Readonly<Record<string, number>>): string {
  const parts = Object.keys(moved)
    .sort()
    .map((k) => `${k}.${String(roundPct(moved[k]!)).replace(".", "_")}`);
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
 * The chart's y range in log space: from just under the band's lowest 25th percentile to just over
 * its highest 75th (only the middle half is drawn since 2026-12-06), always showing 1x, the -50% stop and the 2x, and never past 0.2x or 12x.
 */
export function yDomain(bands: readonly (readonly SimBandPoint[])[]): { lo: number; hi: number } {
  let min = 0.45;
  let max = 2.2;
  for (const b of bands)
    for (const p of b) {
      min = Math.min(min, p.p25);
      max = Math.max(max, p.p75);
    }
  return { lo: Math.max(0.2, min * 0.9), hi: Math.min(12, max * 1.12) };
}

/**
 * Market-cap ticks for a chart drawn in multiples of `base` dollars: round 1-2-5 dollar levels
 * inside the range, as multiples, so the axis reads "$20K, $50K, $100K" whatever the start.
 */
export function mcapTicks(lo: number, hi: number, base: number): number[] {
  if (!(base > 0)) return [];
  const out: number[] = [];
  const from = Math.floor(Math.log10(lo * base));
  const to = Math.ceil(Math.log10(hi * base));
  for (let e = from; e <= to; e++)
    for (const s of [1, 2, 5]) {
      const m = (s * 10 ** e) / base;
      if (m >= lo && m <= hi) out.push(m);
    }
  return out;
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

/**
 * What the wallet groups hold together, % of supply: every bag knob at its place (a knob that
 * starts unknown counts 0) plus the groups that aren't knobs. Each wallet is in one group, so this
 * can't pass the whole supply (user ask 2026-12-06).
 */
export function bagsTotal(
  knobs: readonly SimKnob[],
  moved: Readonly<Record<string, number>>,
  start: Readonly<Record<string, number | null>>,
  fixed = 0,
): number {
  return knobs
    .filter((k) => k.group !== null)
    .reduce((s, k) => {
      const p = moved[k.knob] ?? start[k.knob];
      return s + (p === undefined || p === null ? 0 : Math.max(0, knobValue(k.pcts, p)));
    }, fixed);
}

/**
 * A bag knob's place, pulled back so the groups together stay within `max`% of the supply.
 * Other knobs pass through. `capped` says it was pulled back.
 */
export function capBagPct(
  knobs: readonly SimKnob[],
  moved: Readonly<Record<string, number>>,
  start: Readonly<Record<string, number | null>>,
  knob: string,
  p: number,
  fixed = 0,
  max = 100,
): { p: number; capped: boolean } {
  const k = knobs.find((x) => x.knob === knob);
  if (!k || k.group === null) return { p, capped: false };
  const others = bagsTotal(
    knobs.filter((x) => x.knob !== knob),
    moved,
    start,
    fixed,
  );
  const room = max - others;
  if (knobValue(k.pcts, p) <= room + 1e-9) return { p, capped: false };
  let q = Math.min(p, pctForValue(k.pcts, Math.max(0, room)));
  while (q > 0 && knobValue(k.pcts, q) > room + 1e-9) q = roundPct(q - 0.01);
  return { p: Math.max(0, q), capped: true };
}

/** A link's knobs with each bag pulled back, in order, so the groups fit inside the supply. */
export function fitSupply(
  knobs: readonly SimKnob[],
  moved: Readonly<Record<string, number>>,
  start: Readonly<Record<string, number | null>>,
  fixed = 0,
  max = 100,
): Record<string, number> {
  const out: Record<string, number> = { ...moved };
  for (const k of knobs) {
    if (k.group === null || out[k.knob] === undefined) continue;
    out[k.knob] = capBagPct(knobs, out, start, k.knob, out[k.knob]!, fixed, max).p;
  }
  return out;
}
