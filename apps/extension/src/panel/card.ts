import { usdShort } from "../shared/format";
import { namedRate } from "../shared/rate";
import { isMintAddress } from "../shared/mint";
import type { OverlaySafety, OverlaySettings, OverlayToken, Site } from "../shared/types";
import { devReading, firstAlert, type RowVerdict } from "../shared/verdict";

/**
 * One alerted token in the panel. Text from the token (names, filter names, the AI's reasoning)
 * is written with textContent only, never as HTML: whoever launched a token chose its name.
 * Site links are built from a valid mint only, on fixed hosts.
 */

export const SITE_NAMES: Record<Site, string> = { axiom: "Axiom", terminal: "Terminal", gmgn: "GMGN" };

/** Each site's token page (the same pages the web app links to, apps/web/src/appearance.ts). */
export function siteUrl(site: Site, mint: string): string {
  const m = encodeURIComponent(mint);
  if (site === "axiom") return `https://axiom.trade/t/${m}`;
  if (site === "terminal") return `https://trade.padre.gg/trade/solana/${m}`;
  return `https://gmgn.ai/sol/token/${m}`;
}

/**
 * TrenchScanner's Pro trade window for the coin (the site's ?tradeWindow= link, its
 * TradeWindow.tsx), with the extension's account as its panel shows it, so the window can say when
 * the site is signed in to another wallet.
 */
export function tradeWindowUrl(
  mint: string,
  account: string | null,
  fill: { buy?: number; sell?: number } = {},
): string {
  const as = account ? `&as=${encodeURIComponent(account)}` : "";
  // The site fills only a buy of up to 100 SOL or a whole percent from 1 to 100 (its tradeLink.ts).
  const buy = fill.buy !== undefined && fill.buy > 0 && fill.buy <= 100 ? `&buy=${fill.buy}` : "";
  const sell =
    !buy && fill.sell !== undefined && Number.isInteger(fill.sell) && fill.sell >= 1 && fill.sell <= 100
      ? `&sell=${fill.sell}`
      : "";
  return `https://trenchscanner.app/?tradeWindow=${encodeURIComponent(mint)}${as}${buy}${sell}`;
}

/** The coin's token view on TrenchScanner, bubble map and all (the site's ?token= link). */
export function trenchUrl(mint: string): string {
  return `https://trenchscanner.app/?token=${encodeURIComponent(mint)}`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function link(text: string, href: string, className = ""): HTMLAnchorElement {
  const a = el("a", className, text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function line(left: string | Node, right: string, rightClass = ""): HTMLDivElement {
  const row = el("div", "line");
  const l = el("span", "l");
  l.append(left);
  row.append(l, el("span", `r ${rightClass}`.trim(), right));
  return row;
}

export function usd(value: number | null | undefined): string {
  return value === null || value === undefined ? "–" : usdShort(value);
}

export function ago(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  return `${Math.round(s / 3600)}h`;
}

/** The square sizes the two image CDNs resize to (as apps/web/src/format.ts, checked 2026-10-14/23). */
const DEXSCREENER_SIZES = [64, 128, 160, 256, 800];
const PUMP_SIZES = [32, 40, 48, 64, 86, 96, 128, 256, 300, 400];

/**
 * Where to load a token's image from, in order: DexScreener's small thumbnail, Pump.fun's CDN for
 * a Pump.fun mint, then the launcher's own URL. https only; empty when there is nothing to show.
 */
export function imageSources(token: OverlayToken, size: number): string[] {
  const out: string[] = [];
  let url: URL | null;
  try {
    url = token.image ? new URL(token.image) : null;
  } catch {
    url = null;
  }
  if (
    url &&
    url.protocol === "https:" &&
    url.hostname === "cdn.dexscreener.com" &&
    url.searchParams.has("width")
  ) {
    const fit = DEXSCREENER_SIZES.find((s) => s >= size) ?? 800;
    if (fit < Number(url.searchParams.get("width"))) {
      const thumb = new URL(url);
      thumb.searchParams.set("width", String(fit));
      thumb.searchParams.set("height", String(fit));
      thumb.searchParams.set("quality", "80");
      out.push(thumb.toString());
    }
  }
  if (isMintAddress(token.mint) && token.mint.endsWith("pump")) {
    const fit = PUMP_SIZES.find((s) => s >= size) ?? 400;
    out.push(`https://images.pump.fun/coin-image/${token.mint}?variant=${fit}x${fit}`);
  }
  if (url && url.protocol === "https:") out.push(url.toString());
  return [...new Set(out)];
}

/**
 * The token's image, moving to the next source on error, and its initials when none loads. `size`
 * is the box's CSS size; the image asked for is twice that, for sharp screens.
 */
function avatar(token: OverlayToken, size = 32, className = "avatar"): HTMLElement {
  const box = el("span", className, (token.symbol ?? "?").slice(0, 2).toUpperCase());
  const sources = imageSources(token, size * 2);
  if (sources.length === 0) return box;
  const img = el("img");
  img.alt = "";
  img.referrerPolicy = "no-referrer";
  img.decoding = "async";
  let next = 0;
  img.addEventListener("error", () => {
    if (next < sources.length) img.src = sources[next++]!;
    else img.remove();
  });
  img.addEventListener("load", () => box.classList.add("loaded"));
  img.src = sources[next++]!;
  box.append(img);
  return box;
}

/** The address, shortened, that copies the whole address when clicked. */
function copyButton(mint: string): HTMLButtonElement {
  const short = `${mint.slice(0, 4)}…${mint.slice(-4)}`;
  const button = el("button", "ca", short);
  button.type = "button";
  button.title = "Copy the contract address";
  button.setAttribute("aria-label", `Copy contract address ${short}`);
  let reset: number | undefined;
  button.addEventListener("click", () => {
    void navigator.clipboard.writeText(mint).then(
      () => {
        button.textContent = "Copied";
        button.classList.add("done");
        window.clearTimeout(reset);
        reset = window.setTimeout(() => {
          button.textContent = short;
          button.classList.remove("done");
        }, 1200);
      },
      () => (button.textContent = "Copy failed"),
    );
  });
  return button;
}

/** The safety screen's verdict on the newest scan, and why it fails (user ask 2026-10-25). */
export function safetyLine(safety: OverlaySafety): HTMLElement {
  const row = line("Safety screen", safety.passed ? "Passed" : "Failed", safety.passed ? "up" : "down");
  if (safety.passed || safety.reasons.length === 0) return row;
  const box = el("div", "safety");
  const why = safety.reasons.map((r) => r.charAt(0).toUpperCase() + r.slice(1)).join(". ");
  box.append(row, el("p", "safety-why", `${why}.`));
  return box;
}

/** When the token alerted this reader: its first call or match, as the card's "Alerted at" cap. */
export function alertedAt(token: OverlayToken): string | null {
  return firstAlert(token)?.at ?? null;
}

/** Where a card's 2x bar stands: now and the peak, as multiples of the alert's (or entry's) cap. */
export function runOf(
  token: OverlayToken,
  first: number | null,
  nowMcap: number | null,
  withPeak: boolean,
): { x: number | null; peak: number | null } {
  if (first === null || first <= 0 || nowMcap === null) return { x: null, peak: null };
  const x = nowMcap / first;
  if (!withPeak) return { x, peak: null };
  const peaks = [...token.modelCalls, ...token.filterMatches].map((a) => a.peakMcapUsd ?? 0);
  return { x, peak: Math.max(nowMcap, ...peaks) / first };
}

/** The goal metric's bar (CLAUDE.md: 2x from the alert): filled to now, the peak marked, 2x at the end. */
function goalBar(x: number, peak: number | null): HTMLElement {
  const track = el("div", "track");
  track.setAttribute("role", "img");
  track.setAttribute(
    "aria-label",
    `${x.toFixed(2)}x of the 2x goal${peak === null ? "" : `, peaked ${peak.toFixed(2)}x`}`,
  );
  const fill = el("i", x >= 1 ? "up" : "down");
  fill.style.width = `${Math.min(100, Math.max(0, (x / 2) * 100)).toFixed(1)}%`;
  track.append(fill);
  if (peak !== null && peak > x) {
    const mark = el("span", "pk");
    mark.style.left = `${Math.min(100, (peak / 2) * 100).toFixed(1)}%`;
    mark.title = `Peaked ${peak.toFixed(2)}x`;
    track.append(mark);
  }
  return track;
}

/**
 * Where a multiple sits on a centred track (user ask 2026-12-17, Second Chance), from 0 to 1: the
 * first look in the middle, a fall running left in proportion to the loss (-100% at the left end),
 * a rise running right on a log scale to 10x at the right end, as the site's cards run to 10x.
 */
export function centrePos(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  if (x < 1) return 0.5 * x;
  return Math.min(1, 0.5 + 0.5 * Math.log10(x));
}

function centreBar(x: number, peak: number | null): HTMLElement {
  const wrap = el("div", "ctrack-wrap");
  const track = el("div", "track centred");
  track.setAttribute("role", "img");
  const move = Math.round((x - 1) * 100);
  track.setAttribute(
    "aria-label",
    `${move >= 0 ? "+" : ""}${move}% since the first look${peak === null ? "" : `, peaked ${peak.toFixed(2)}x`}`,
  );
  const at = centrePos(x);
  const fill = el("i", x >= 1 ? "up" : "down");
  fill.style.left = `${(Math.min(at, 0.5) * 100).toFixed(1)}%`;
  fill.style.width = `${(Math.abs(at - 0.5) * 100).toFixed(1)}%`;
  track.append(fill);
  const mid = el("span", "mid");
  const goal = el("span", "goal");
  goal.style.left = `${(centrePos(2) * 100).toFixed(1)}%`;
  track.append(mid, goal);
  if (peak !== null && peak > x) {
    const mark = el("span", "pk");
    mark.style.left = `${(centrePos(peak) * 100).toFixed(1)}%`;
    mark.title = `Peaked ${peak.toFixed(2)}x`;
    track.append(mark);
  }
  const ends = el("div", "cends");
  ends.setAttribute("aria-hidden", "true");
  const label = (text: string, left: number) => {
    const span = el("span", "", text);
    span.style.left = `${(left * 100).toFixed(1)}%`;
    return span;
  };
  ends.append(label("-100%", 0), label("0%", 0.5), label("2x", centrePos(2)), label("10x", 1));
  wrap.append(track, ends);
  return wrap;
}

/** The portrait's caption: what alerted the coin (its first model, else its first filter). */
function sourceOf(token: OverlayToken): string | null {
  const call = token.modelCalls[0];
  if (call) return call.name ?? call.model;
  return token.filterMatches[0]?.filterName ?? null;
}

/**
 * One coin as a HUD card (extension redesign, user pick 2026-12-16, "D", with the token's image in
 * the portrait): the image, the move since the alert as a multiple with its bar to the 2x goal,
 * then the calls, flags and links. The panel puts the condensed bubble map under the top
 * (panel.ts withMap).
 */
export function tokenCard(
  token: OverlayToken,
  verdict: RowVerdict,
  settings: OverlaySettings,
  now = Date.now(),
  /** The market cap the move is measured from, in place of the first alert's (Trade Buddy's entry). */
  anchor?: {
    label: string;
    mcapUsd: number | null;
    nowMcapUsd?: number | null;
    at?: string;
    /** The portrait's caption, in place of the label's first word. */
    caption?: string;
    /** A centred track, falls left and rises right to 10x (Second Chance), in place of the 2x goal bar. */
    centred?: boolean;
  },
  /** The card's Snooze button; none without it. */
  snooze?: (mint: string, minutes: number) => void,
): HTMLElement {
  const card = el("article", `card ${verdict.ring ?? ""}`.trim());
  const valid = isMintAddress(token.mint);

  const hero = el("div", "hero");
  const portrait = el("div", "portrait");
  portrait.append(avatar(token, 76, "avatar big"));
  const source = anchor ? (anchor.caption ?? anchor.label.replace(/ at$/, "")) : sourceOf(token);
  if (source) portrait.append(el("span", "cap", source));
  const body = el("div", "body");

  const head = el("div", "top");
  const name = el("div", "name");
  name.append(el("b", "", token.symbol ?? "?"));
  if (token.name && token.name !== token.symbol) name.append(el("span", "full", token.name));
  const when = anchor?.at ?? alertedAt(token);
  head.append(name, el("span", "when", when ? ago(when, now) : ""));
  body.append(head);

  const first = anchor ? anchor.mcapUsd : (firstAlert(token)?.mcapUsd ?? null);
  const nowMcap = anchor?.nowMcapUsd ?? token.liveMcapUsd ?? token.stats?.marketCapUsd ?? null;
  const { x, peak } = runOf(token, first, nowMcap, !anchor);
  const moved = x === null ? null : x - 1;
  const change = moved === null ? "" : ` (${moved >= 0 ? "+" : ""}${Math.round(moved * 100)}%)`;
  // Green since the alert when up, red when down.
  const trend = moved === null ? "" : moved >= 0 ? "up" : "down";
  if (x !== null) body.append(el("b", `mult ${trend}`, `${x.toFixed(2)}x`));
  body.append(
    line(
      first === null ? "Market cap" : `${anchor?.label ?? "Alerted"} ${usd(first)}`,
      `now ${usd(nowMcap)}${change}`,
      trend,
    ),
  );
  if (x !== null && anchor?.centred) body.append(centreBar(x, peak));
  else if (x !== null) {
    body.append(goalBar(x, peak));
    const legend = el("div", "tl");
    legend.append(
      el("span", "", peak !== null && peak > x ? `peak ${peak.toFixed(1)}x` : ""),
      el("span", "", "2x goal"),
    );
    body.append(legend);
  }
  hero.append(portrait, body);
  card.append(hero);

  const tags = el("div", "tags");
  for (const call of token.modelCalls) {
    tags.append(el("span", "tag tm", namedRate(call.name ?? call.model, call.calibratedPct)));
  }
  for (const match of token.filterMatches) tags.append(el("span", "tag tf", match.filterName));
  if (token.ai) {
    const buy = token.ai.decision === "buy";
    const p = token.ai.probability2x;
    tags.append(
      el(
        "span",
        `tag ${buy ? "tb" : "tn"}`,
        `AI ${token.ai.decision.toUpperCase()}${p === null ? "" : ` ${Math.round(p * 100)}%`}`,
      ),
    );
  }
  if (tags.childElementCount > 0) card.append(tags);

  const flags = el("div", "flags");
  for (const flag of verdict.flags)
    flags.append(el("span", `chip ${flag.level}`, `${flag.short} ${flag.text}`));
  if (token.safety?.passed) flags.append(el("span", "chip ok", "SAFE"));
  if (flags.childElementCount > 0) card.append(flags);
  if (token.safety && !token.safety.passed) card.append(safetyLine(token.safety));

  // The creator's other launches (user ask 2026-10-27).
  const dev = devReading(token);
  if (dev) {
    card.append(line("Dev", dev.text, dev.level === "hi" ? "down" : dev.level === "mid" ? "warn" : ""));
    if (dev.family) card.append(el("p", "note", `${dev.family}.`));
  }

  if (token.ai?.reasoning) {
    const why = el("details", "why");
    why.append(el("summary", "", "Why the AI said so"), el("p", "", token.ai.reasoning));
    card.append(why);
  }

  const foot = el("div", "foot");
  const open = el("div", "open");
  if (valid) {
    for (const site of Object.keys(SITE_NAMES) as Site[]) {
      if (settings.sites[site]) open.append(link(SITE_NAMES[site], siteUrl(site, token.mint), "site"));
    }
    open.append(link("TrenchScanner", trenchUrl(token.mint), "site ts"));
  }
  foot.append(open);
  if (valid) {
    const end = el("div", "end");
    if (snooze) {
      const z = el("button", "ca snooze", "Snooze 1h");
      z.type = "button";
      z.title = "Hide this coin's card, ring, pill and alerts for an hour";
      z.addEventListener("click", () => snooze(token.mint, 60));
      end.append(z);
    }
    end.append(copyButton(token.mint));
    foot.append(end);
  }
  card.append(foot);
  return card;
}

/**
 * The alerts' last hours at a glance (user ask 2026-10-27): how many, how many reached 2x since
 * their alert (their recorded peak, or the cap now), the best of them, and the median peak.
 */
export function scorecard(tokens: readonly OverlayToken[]): HTMLElement | null {
  const runs = tokens.flatMap((token) => {
    const first = firstAlert(token);
    const at = first?.mcapUsd ?? null;
    if (!first || at === null || at <= 0) return [];
    const now = token.liveMcapUsd ?? token.stats?.marketCapUsd ?? 0;
    const peaks = [...token.modelCalls, ...token.filterMatches].map((a) => a.peakMcapUsd ?? 0);
    return [{ token, x: Math.max(now, ...peaks) / at, win: first.win ?? null }];
  });
  if (runs.length === 0) return null;
  const sorted = runs.map((r) => r.x).sort((a, b) => a - b);
  const mid = sorted.length / 2;
  const median = sorted.length % 2 ? sorted[Math.floor(mid)]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const best = runs.reduce((a, b) => (b.x > a.x ? b : a));
  // Wins as the project counts them (bug scan 2026-12-16, user pick 2026-12-17): the alert's own
  // graded verdict, 2x within 15 minutes before a -50% stop (curation/labels.ts). It read "reached
  // 2x" from the peak at any time since, which counted slow runs and runs after a stop-out as
  // wins. An alert isn't graded until its 30-minute window closes, so those are counted apart.
  const graded = runs.filter((r) => r.win !== null);
  const won = graded.filter((r) => r.win === true).length;
  const grading = runs.length - graded.length;
  // The HUD's summary (user pick 2026-12-16): a ring of the share that won, the counts and the
  // median peak beside it, the best run on the right.
  const box = el("div", "score");
  const ring = el("div", "ring");
  ring.style.setProperty("--p", graded.length ? `${((won / graded.length) * 100).toFixed(1)}%` : "0%");
  ring.append(el("b", "", graded.length ? `${won}/${graded.length}` : "…"));
  ring.title = "2x within 15 minutes of the alert, before a 50% drop";
  const text = el("div", "stat");
  text.append(
    el(
      "b",
      won > 0 ? "up" : "",
      graded.length
        ? `${won} of ${graded.length} won`
        : `${runs.length} alert${runs.length === 1 ? "" : "s"} grading`,
    ),
    el(
      "span",
      "",
      `2x in 15m${grading && graded.length ? ` · ${grading} grading` : ""} · median peak ${median.toFixed(1)}x`,
    ),
  );
  const top = el("div", `stat best ${best.x >= 2 ? "up" : ""}`.trim());
  top.append(el("b", "", `${best.x.toFixed(1)}x`), el("span", "", `best peak, ${best.token.symbol ?? "?"}`));
  box.append(ring, text, top);
  return box;
}
