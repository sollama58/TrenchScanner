import { ago, imageSources, siteUrl, SITE_NAMES, trenchUrl, usd } from "../panel/card";
import { blockTotals, CLUSTER_COLORS, holderTags } from "../shared/holders";
import { isMintAddress } from "../shared/mint";
import { quotedRateLong, quotedRateShort } from "../shared/rate";
import { FLAG_IDS, FLAG_LABELS } from "../shared/settings";
import { colorsOf, signalLook, type TooltipPrefs } from "../shared/tooltip";
import type { OverlayBubbleMap, OverlayCount, OverlaySettings, OverlayToken, Site } from "../shared/types";
import { devReading, readFlag, trendOf, verdictFor, type FlagLevel } from "../shared/verdict";

/**
 * The coin window's Coin tab (user ask 2026-12-08): one card with everything the extension knows
 * of the coin. The head (picture, name, CA, market cap and its move since the first alert, the
 * safety screen), the reader's model calls with each one's quoted 2x rate and peak since, filter
 * matches and the AI's verdict, the holder numbers graded against the reader's own limits, the
 * bubble map's totals and launch blocks, the creator's record, and the top holders with the
 * holder markers' tags. Text from the token (its name, the AI's reasoning) is written with
 * textContent only; links are built from a valid mint on fixed hosts.
 */

/** How many of the map's top holders the card lists. */
export const CARD_HOLDERS = 25;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function section(title: string, ...children: Node[]): HTMLElement {
  const box = el("section", "sec");
  box.append(el("h3", "", title), ...children);
  return box;
}

/** A multiple of the alert's cap: "2.4x". */
const times = (peak: number | null | undefined, from: number | null | undefined) =>
  peak && from ? peak / from : null;
const timesText = (x: number | null) => (x === null ? "–" : `${x >= 10 ? Math.round(x) : x.toFixed(1)}x`);
const countText = (c: OverlayCount | null) => (c ? `${c.count} of ${c.of}` : "");
const pctText = (n: number | null | undefined) =>
  n === null || n === undefined ? "–" : `${n >= 10 ? Math.round(n) : n.toFixed(1)}%`;

/** A thin bar for a share, 0-100. */
function bar(pct: number, tone: string): HTMLElement {
  const track = el("span", "bar");
  const fill = el("i");
  fill.style.width = `${Math.max(2, Math.min(100, pct))}%`;
  fill.style.background = tone;
  track.append(fill);
  return track;
}

function avatar(token: OverlayToken | null, mint: string, symbol: string | null): HTMLElement {
  const box = el("div", "avatar");
  box.textContent = (symbol ?? "?").slice(0, 2).toUpperCase();
  const sources = token ? imageSources(token, 112) : [];
  if (sources.length > 0) {
    const img = el("img");
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    let i = 0;
    img.src = sources[0]!;
    img.addEventListener("error", () => {
      i += 1;
      if (i < sources.length) img.src = sources[i]!;
      else img.remove();
    });
    img.addEventListener("load", () => box.classList.add("has-img"));
    box.append(img);
  }
  box.dataset.mint = mint;
  return box;
}

function copyButton(mint: string): HTMLButtonElement {
  const b = el("button", "ca", `${mint.slice(0, 4)}…${mint.slice(-4)}`);
  b.type = "button";
  b.title = "Copy the contract address";
  b.addEventListener("click", () => {
    void navigator.clipboard?.writeText(mint).then(() => {
      b.textContent = "Copied ✓";
      window.setTimeout(() => (b.textContent = `${mint.slice(0, 4)}…${mint.slice(-4)}`), 1_400);
    });
  });
  return b;
}

/** The card's head: picture, names, CA, market cap now and since the alert, the safety screen. */
function head(
  mint: string,
  token: OverlayToken | null,
  map: OverlayBubbleMap | null,
  now: number,
): HTMLElement {
  const symbol = token?.symbol ?? map?.symbol ?? null;
  const box = el("header", "hero");
  const id = el("div", "id");
  const names = el("div", "names");
  names.append(el("b", "sym", symbol ? `$${symbol}` : "Unknown coin"));
  if (token?.name && token.name !== symbol) names.append(el("span", "full", token.name));
  const sub = el("div", "sub");
  sub.append(copyButton(mint));
  const first = token ? earliestAlert(token) : null;
  if (first) sub.append(el("span", "when", `alerted ${ago(first.at, now)} ago`));
  names.append(sub);
  id.append(avatar(token, mint, symbol), names);

  const cap = el("div", "cap");
  const nowMcap = token?.liveMcapUsd ?? token?.stats?.marketCapUsd ?? null;
  cap.append(el("span", "k", "Market cap"), el("b", "v", usd(nowMcap)));
  const from = first?.mcapUsd ?? null;
  if (from && nowMcap) {
    const move = (nowMcap - from) / from;
    cap.append(
      el(
        "span",
        `move ${move >= 0 ? "up" : "down"}`,
        `${move >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(move * 100))}% since ${usd(from)}`,
      ),
    );
  }
  box.append(id, cap);

  const chips = el("div", "chips");
  if (token?.safety) {
    const s = token.safety;
    const chip = el(
      "span",
      `chip ${s.passed ? "ok" : "hi"}`,
      s.passed ? "✓ Safety passed" : "✕ Safety failed",
    );
    if (!s.passed && s.reasons.length) chip.title = s.reasons.join("; ");
    chips.append(chip);
  }
  if (token?.stats?.holderCount != null)
    chips.append(el("span", "chip", `${token.stats.holderCount} holders`));
  if (token?.stats?.takenAt)
    chips.append(el("span", "chip dim", `scanned ${ago(token.stats.takenAt, now)} ago`));
  if (chips.childElementCount) box.append(chips);
  if (token?.safety && !token.safety.passed && token.safety.reasons.length) {
    box.append(
      el(
        "p",
        "why-unsafe",
        `${token.safety.reasons.map((r) => r.charAt(0).toUpperCase() + r.slice(1)).join(". ")}.`,
      ),
    );
  }
  return box;
}

function earliestAlert(token: OverlayToken): { at: string; mcapUsd: number | null } | null {
  let first: { at: string; mcapUsd: number | null } | null = null;
  for (const a of [...token.modelCalls, ...token.filterMatches])
    if (!first || Date.parse(a.at) < Date.parse(first.at)) first = a;
  return first;
}

/** The reader's model calls, filter matches and the AI's verdict. */
function signals(token: OverlayToken, prefs: TooltipPrefs, now: number): HTMLElement | null {
  if (!token.modelCalls.length && !token.filterMatches.length && !token.ai) return null;
  const list = el("div", "signals");
  for (const call of token.modelCalls) {
    const { colors } = signalLook(prefs, call.model, null);
    const row = el("div", "signal");
    row.style.setProperty("--tone", colors.model);
    const top = el("div", "srow");
    const name = el("span", "sname");
    name.append(el("i", "dot"), el("b", "", call.name ?? call.model));
    if (call.tier) name.append(el("span", "tier", call.tier));
    top.append(name, el("span", "sat", `${usd(call.mcapUsd)} · ${ago(call.at, now)} ago`));
    row.append(top);
    const odds = el("div", "odds");
    if (call.calibratedPct !== null) {
      const label = el("span", "olabel", quotedRateShort(call.calibratedPct));
      label.title = quotedRateLong(call.calibratedPct);
      odds.append(label, bar(call.calibratedPct, colors.model));
    } else odds.append(el("span", "olabel dim", "No quoted rate"));
    odds.append(el("span", "conf", `conf ${Math.round(call.confidence)}`));
    const peak = times(call.peakMcapUsd, call.mcapUsd);
    const peakChip = el("span", `peak${peak !== null && peak >= 2 ? " won" : ""}`, `peak ${timesText(peak)}`);
    odds.append(peakChip);
    row.append(odds);
    list.append(row);
  }
  for (const match of token.filterMatches) {
    const { colors } = signalLook(prefs, null, match.filterId);
    const row = el("div", "signal filter");
    row.style.setProperty("--tone", colors.filter);
    const top = el("div", "srow");
    const name = el("span", "sname");
    name.append(el("i", "dot"), el("b", "", match.filterName), el("span", "tier", "filter"));
    top.append(name, el("span", "sat", `${usd(match.mcapUsd)} · ${ago(match.at, now)} ago`));
    const peak = times(match.peakMcapUsd, match.mcapUsd);
    const odds = el("div", "odds");
    odds.append(el("span", `peak${peak !== null && peak >= 2 ? " won" : ""}`, `peak ${timesText(peak)}`));
    row.append(top, odds);
    list.append(row);
  }
  if (token.ai) {
    const buy = token.ai.decision === "buy";
    const row = el("div", `signal ai ${buy ? "buy" : "pass"}`);
    const top = el("div", "srow");
    const name = el("span", "sname");
    name.append(el("i", "dot"), el("b", "", `AI ${token.ai.decision.toUpperCase()}`));
    top.append(name, el("span", "sat", `${ago(token.ai.at, now)} ago`));
    row.append(top);
    if (token.ai.probability2x !== null) {
      const p = Math.round(token.ai.probability2x * (token.ai.probability2x <= 1 ? 100 : 1));
      const odds = el("div", "odds");
      odds.append(el("span", "olabel", `${p}% to 2x`), bar(p, buy ? "var(--ok)" : "var(--dim)"));
      row.append(odds);
    }
    if (token.ai.reasoning) {
      const why = el("details", "why");
      why.append(el("summary", "", "Why"), el("p", "", token.ai.reasoning));
      row.append(why);
    }
    list.append(row);
  }
  return section("Signals", list);
}

/** The holder numbers, each graded against the reader's own limit (off ones still shown, ungraded). */
function healthGrid(token: OverlayToken, settings: OverlaySettings): HTMLElement | null {
  if (!token.stats) return null;
  const grid = el("div", "grid");
  for (const id of FLAG_IDS) {
    const pref = settings.flags[id];
    const reading = readFlag(id, token, pref.on ? pref.threshold : null);
    if (!reading) continue;
    const tile = el("div", `tile ${pref.on ? reading.level : "ok"}`);
    tile.append(el("span", "k", FLAG_LABELS[id].label), el("b", "v", reading.text));
    if (pref.on && pref.threshold !== null && FLAG_LABELS[id].unit !== "bool")
      tile.title = `Your limit: ${pref.threshold}${FLAG_LABELS[id].unit === "%" ? "%" : ""}${trendOf(id, token) ? " · moved in the last 5 min" : ""}`;
    grid.append(tile);
  }
  return grid.childElementCount ? section("Holder health", grid) : null;
}

/** The bubble map's totals and the launch blocks among the top holders. */
function mapTotals(map: OverlayBubbleMap, colors: ReturnType<typeof colorsOf>): HTMLElement | null {
  const t = map.totals;
  const rows: [string, number | null, string, string][] = [
    ["Linked", t.linkedPct, countText(t.linkedCount), colors.risk],
    ["Bundled (linked + KOL)", t.bundledPct, "", colors.risk],
    ["KOL bundled", t.kolBundledPct, "", colors.mid],
    ["Funded the same minute", t.sameMinutePct, countText(t.sameMinuteCount), colors.mid],
    ["CEX-funded", t.cexFundedPct, countText(t.cexFundedCount), colors.link],
    ["Tied to the dev", t.devTiedPct, "", colors.risk],
    ["Transferred supply", t.transferredPct, countText(t.transferredCount), colors.mid],
    ["Top 10", t.top10Pct, "", colors.link],
  ];
  const list = el("div", "totals");
  for (const [label, value, count, tone] of rows) {
    if (value === null) continue;
    const row = el("div", "trow");
    const l = el("span", "tl", label);
    if (count) l.append(el("small", "", ` ${count}`));
    row.append(l, bar(value, tone), el("b", "tv", pctText(value)));
    list.append(row);
  }
  const blocks = blockTotals(map);
  const blockBox = el("div", "blocks");
  for (const b of blocks) {
    const label = b.block === 0 ? "Block 0" : b.block === 1 ? "Block 1" : "Block 0/1";
    const chip = el(
      "span",
      "block",
      `${label} · ${b.count} wallet${b.count === 1 ? "" : "s"} · ${pctText(b.pct)}`,
    );
    chip.title =
      b.block === 1
        ? "Bought in the block right after the launch: snipers that just missed block zero"
        : "Bought in the launch's own block: likely bundled";
    blockBox.append(chip);
  }
  for (const tr of t.traits) {
    if (tr.trait === "blockZero") continue;
    const label =
      { washed: "Washed", sniper: "Snipers", fresh: "Fresh", empty: "Empty" }[tr.trait] ?? tr.trait;
    blockBox.append(el("span", "block soft", `${label} · ${tr.count} · ${pctText(tr.pct)}`));
  }
  if (!list.childElementCount && !blockBox.childElementCount) return null;
  const box = section("Bubble map");
  if (list.childElementCount) box.append(list);
  if (blockBox.childElementCount) box.append(blockBox);
  if (map.clusters.length) {
    const clusters = el("div", "clusters");
    map.clusters.slice(0, 8).forEach((c, i) => {
      const chip = el(
        "span",
        "cluster",
        `C${i + 1} · ${c.count} wallets · ${pctText(c.pct)}${c.creatorLinked ? " · dev" : ""}`,
      );
      chip.style.setProperty("--tone", CLUSTER_COLORS[i % CLUSTER_COLORS.length]!);
      clusters.append(chip);
    });
    box.append(clusters);
  }
  return box;
}

function devSection(token: OverlayToken): HTMLElement | null {
  const dev = devReading(token);
  if (!dev) return null;
  const box = el("div", `dev ${dev.level}`);
  const r = token.dev?.record;
  box.append(el("b", "", dev.text));
  if (r) box.append(el("span", "score", `launch score ${Math.round(r.score)}`));
  const out = section("Creator", box);
  if (dev.family) out.append(el("p", "note", `${dev.family}.`));
  return out;
}

/** The top holders, largest first, each with a share bar and the holder markers' tags. */
function holders(map: OverlayBubbleMap, colors: ReturnType<typeof colorsOf>): HTMLElement | null {
  const top = [...map.holders].sort((a, b) => b.pct - a.pct).slice(0, CARD_HOLDERS);
  if (!top.length) return null;
  const max = top[0]!.pct || 1;
  const list = el("ol", "holders");
  for (const h of top) {
    const row = el("li", "holder");
    const wallet = el("a", "w", `${h.wallet.slice(0, 4)}…${h.wallet.slice(-4)}`);
    if (isMintAddress(h.wallet)) wallet.href = `https://solscan.io/account/${h.wallet}`;
    wallet.target = "_blank";
    wallet.rel = "noopener noreferrer";
    const tags = el("span", "tags");
    for (const tag of holderTags(h, map, colors)) {
      const b = el("b", "htag", tag.text);
      b.title = tag.why;
      b.style.setProperty("--t", tag.color);
      tags.append(b);
    }
    const share = el("span", "share");
    share.append(
      bar(
        (h.pct / max) * 100,
        h.cluster !== null ? CLUSTER_COLORS[h.cluster % CLUSTER_COLORS.length]! : "var(--soft)",
      ),
    );
    share.append(el("b", "", `${h.pct.toFixed(2)}%`));
    row.append(wallet, tags, share);
    list.append(row);
  }
  return section(`Top holders${map.top50 ? " · live top 50" : ""}`, list);
}

function links(mint: string, settings: OverlaySettings): HTMLElement {
  const box = el("div", "links");
  for (const site of Object.keys(SITE_NAMES) as Site[]) {
    if (!settings.sites[site]) continue;
    const a = el("a", "", SITE_NAMES[site]);
    a.href = siteUrl(site, mint);
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    box.append(a);
  }
  const ts = el("a", "ts", "TrenchScanner ↗");
  ts.href = trenchUrl(mint);
  ts.target = "_blank";
  ts.rel = "noopener noreferrer";
  box.append(ts);
  return box;
}

/** The whole Coin tab. */
export function coinCard(
  mint: string,
  token: OverlayToken | null,
  map: OverlayBubbleMap | null,
  settings: OverlaySettings,
  prefs: TooltipPrefs,
  now = Date.now(),
): HTMLElement {
  const colors = colorsOf(prefs);
  const card = el("article", "coin");
  if (token) {
    const v = verdictFor(token, settings);
    const { colors: look } = signalLook(prefs, v.modelId, v.filterId);
    card.style.setProperty(
      "--accent",
      v.ring === "filter" ? look.filter : v.ring ? look.model : "var(--line2)",
    );
    if (v.ring) card.classList.add("alerted");
  }
  card.append(head(mint, token, map, now));
  if (!token)
    card.append(
      el(
        "p",
        "note pad",
        "TrenchScanner has no card for this coin: it hasn't stored it, or it isn't on your feed and opens only with a lookup on TrenchScanner. Its bubble map and holders are below when there are any.",
      ),
    );
  for (const part of [
    token ? signals(token, prefs, now) : null,
    token ? healthGrid(token, settings) : null,
    map ? mapTotals(map, colors) : null,
    token ? devSection(token) : null,
    map ? holders(map, colors) : null,
  ])
    if (part) card.append(part);
  if (isMintAddress(mint)) card.append(links(mint, settings));
  return card;
}

export type { FlagLevel };

export const COIN_CARD_CSS = `
:host { --bg: #0b0c10; --card: #111319; --card2: #161922; --line: #20232d; --line2: #2a2e3a; --ink: #eef0f6;
  --soft: #c7cbd8; --dim: #7d8396; --ok: #3ddc84; --mid: #f8d77a; --hi: #ff6b81;
  display: block; color: var(--ink); font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
* { box-sizing: border-box; }
.pane-body { padding: 4px 2px 14px; }
.status { color: var(--dim); padding: 18px 6px; text-align: center; }
.status.warn { color: var(--mid); }
.cmap { cursor: pointer; }
.expand { all: unset; display: block; width: 100%; box-sizing: border-box; margin-top: 8px; padding: 9px;
  text-align: center; border-radius: 10px; border: 1px solid var(--line); color: #ff7a35;
  font: 600 12.5px system-ui, -apple-system, "Segoe UI", sans-serif; cursor: pointer; }
.expand:hover { background: var(--card2); }
.expand:focus-visible { outline: 2px solid #3fd7c9; outline-offset: 1px; }
.coin { position: relative; border-radius: 14px; overflow: hidden; background:
  radial-gradient(140% 70% at 0% 0%, color-mix(in srgb, var(--accent, #2a2e3a) 16%, transparent), transparent 60%), var(--card);
  border: 1px solid var(--line2); box-shadow: 0 1px 0 rgba(255,255,255,.04) inset, 0 18px 40px -24px rgba(0,0,0,.8); }
.coin.alerted { border-color: color-mix(in srgb, var(--accent) 45%, var(--line2)); }
.coin.alerted::before { content: ""; position: absolute; inset: 0 0 auto 0; height: 2px;
  background: linear-gradient(90deg, transparent, var(--accent), transparent); }
.hero { padding: 14px 14px 12px; display: grid; grid-template-columns: 1fr auto; gap: 10px 12px; align-items: center; }
.id { display: flex; gap: 11px; align-items: center; min-width: 0; }
.avatar { position: relative; flex: none; width: 46px; height: 46px; border-radius: 12px; overflow: hidden; display: grid; place-items: center;
  background: linear-gradient(135deg, #262a36, #181b24); color: var(--dim); font: 700 14px ui-monospace, Menlo, monospace;
  box-shadow: 0 0 0 1px var(--line2), 0 6px 16px -8px rgba(0,0,0,.8); }
.avatar img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.names { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.sym { font-size: 17px; letter-spacing: -.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.full { color: var(--dim); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sub { display: flex; gap: 8px; align-items: center; margin-top: 2px; }
.ca { all: unset; cursor: pointer; font: 500 11px ui-monospace, Menlo, monospace; color: var(--soft); padding: 1px 6px; border-radius: 5px;
  background: var(--card2); border: 1px solid var(--line); }
.ca:hover { color: var(--ink); border-color: var(--line2); }
.when { color: var(--dim); font-size: 11.5px; }
.cap { text-align: right; display: flex; flex-direction: column; align-items: flex-end; gap: 1px; }
.cap .k { color: var(--dim); font-size: 10.5px; text-transform: uppercase; letter-spacing: .08em; }
.cap .v { font: 700 18px ui-monospace, "SF Mono", Menlo, monospace; letter-spacing: -.02em; }
.move { font: 600 11.5px ui-monospace, Menlo, monospace; }
.move.up { color: var(--ok); } .move.down { color: var(--hi); }
.chips { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 6px; }
.chip { font-size: 11.5px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: var(--card2); border: 1px solid var(--line2); color: var(--soft); }
.chip.ok { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 40%, transparent); background: color-mix(in srgb, var(--ok) 10%, transparent); }
.chip.hi { color: var(--hi); border-color: color-mix(in srgb, var(--hi) 40%, transparent); background: color-mix(in srgb, var(--hi) 10%, transparent); }
.chip.dim { color: var(--dim); font-weight: 500; }
.why-unsafe { grid-column: 1 / -1; margin: 0; color: var(--hi); font-size: 12px; }
.sec { padding: 12px 14px; border-top: 1px solid var(--line); }
.sec h3 { margin: 0 0 8px; font: 600 10.5px/1 ui-monospace, Menlo, monospace; letter-spacing: .1em; text-transform: uppercase; color: var(--dim); }
.signals { display: flex; flex-direction: column; gap: 7px; }
.signal { --tone: var(--soft); padding: 8px 10px; border-radius: 10px; background: var(--card2);
  border: 1px solid color-mix(in srgb, var(--tone) 28%, var(--line)); }
.signal.ai.buy { --tone: var(--ok); } .signal.ai.pass { --tone: var(--dim); }
.srow { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.sname { display: inline-flex; align-items: center; gap: 7px; min-width: 0; }
.sname b { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--tone); box-shadow: 0 0 8px var(--tone); }
.tier { font-size: 10.5px; color: var(--dim); text-transform: uppercase; letter-spacing: .06em; padding: 0 5px; border: 1px solid var(--line2); border-radius: 4px; }
.sat { color: var(--dim); font: 500 11px ui-monospace, Menlo, monospace; white-space: nowrap; }
.odds { display: flex; align-items: center; gap: 8px; margin-top: 6px; }
.olabel { font-weight: 600; font-size: 12px; white-space: nowrap; color: var(--ink); }
.olabel.dim { color: var(--dim); font-weight: 500; }
.odds .bar { flex: 1; }
.conf { color: var(--dim); font: 500 11px ui-monospace, Menlo, monospace; white-space: nowrap; }
.peak { font: 600 11px ui-monospace, Menlo, monospace; padding: 1px 6px; border-radius: 5px; color: var(--soft); background: #1d212b; white-space: nowrap; }
.peak.won { color: #10200f; background: var(--ok); }
.bar { display: block; height: 6px; border-radius: 99px; background: #1f2330; overflow: hidden; min-width: 40px; }
.bar i { display: block; height: 100%; border-radius: inherit; }
.why { margin-top: 6px; }
.why summary { cursor: pointer; color: var(--dim); font-size: 12px; }
.why p { margin: 6px 0 0; color: var(--soft); font-size: 12px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(118px, 1fr)); gap: 6px; }
.tile { padding: 7px 9px; border-radius: 9px; background: var(--card2); border: 1px solid var(--line); display: flex; flex-direction: column; gap: 2px; }
.tile .k { color: var(--dim); font-size: 11px; line-height: 1.25; }
.tile .v { font: 700 14px ui-monospace, Menlo, monospace; }
.tile.mid { border-color: color-mix(in srgb, var(--mid) 45%, transparent); } .tile.mid .v { color: var(--mid); }
.tile.hi { border-color: color-mix(in srgb, var(--hi) 50%, transparent); background: color-mix(in srgb, var(--hi) 8%, var(--card2)); } .tile.hi .v { color: var(--hi); }
.totals { display: flex; flex-direction: column; gap: 6px; }
.trow { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(60px, 1fr) 44px; gap: 10px; align-items: center; }
.tl { color: var(--soft); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tl small { color: var(--dim); }
.tv { text-align: right; font: 600 12px ui-monospace, Menlo, monospace; }
.blocks, .clusters { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.block { font: 600 11px ui-monospace, Menlo, monospace; padding: 2px 8px; border-radius: 6px; color: var(--hi);
  background: color-mix(in srgb, var(--hi) 10%, transparent); border: 1px solid color-mix(in srgb, var(--hi) 35%, transparent); }
.block.soft { color: var(--soft); background: var(--card2); border-color: var(--line2); }
.cluster { --tone: #888; font: 600 11px ui-monospace, Menlo, monospace; padding: 2px 8px; border-radius: 6px; color: var(--tone);
  background: color-mix(in srgb, var(--tone) 10%, transparent); border: 1px solid color-mix(in srgb, var(--tone) 35%, transparent); }
.dev { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 9px; background: var(--card2); border: 1px solid var(--line); }
.dev.mid { border-color: color-mix(in srgb, var(--mid) 45%, transparent); } .dev.hi { border-color: color-mix(in srgb, var(--hi) 50%, transparent); }
.dev .score { color: var(--dim); font: 500 11px ui-monospace, Menlo, monospace; white-space: nowrap; }
.note { color: var(--dim); font-size: 12px; margin: 6px 0 0; }
.note.pad { padding: 0 14px 12px; margin: 0; }
.holders { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; counter-reset: h; }
.holder { counter-increment: h; display: grid; grid-template-columns: 22px 78px minmax(0, 1fr) minmax(90px, 0.9fr); gap: 8px; align-items: center;
  padding: 4px 6px; border-radius: 7px; }
.holder:hover { background: var(--card2); }
.holder::before { content: counter(h); color: var(--dim); font: 500 10.5px ui-monospace, Menlo, monospace; text-align: right; }
.holder .w { color: var(--soft); text-decoration: none; font: 500 11.5px ui-monospace, Menlo, monospace; }
.holder .w:hover { color: var(--ink); text-decoration: underline; }
.tags { display: flex; flex-wrap: wrap; gap: 3px; min-width: 0; }
.htag { font: 600 9.5px/1.5 ui-monospace, Menlo, monospace; padding: 0 4px; border-radius: 4px; color: var(--t);
  background: color-mix(in srgb, var(--t) 16%, transparent); border: 1px solid color-mix(in srgb, var(--t) 45%, transparent); }
.share { display: grid; grid-template-columns: 1fr 48px; gap: 6px; align-items: center; }
.share b { text-align: right; font: 600 11.5px ui-monospace, Menlo, monospace; }
.links { display: flex; flex-wrap: wrap; gap: 6px; padding: 12px 14px 14px; border-top: 1px solid var(--line); }
.links a { color: var(--soft); text-decoration: none; font-size: 12px; font-weight: 600; padding: 4px 10px; border-radius: 8px; background: var(--card2); border: 1px solid var(--line2); }
.links a:hover { color: var(--ink); border-color: #3a3f4e; }
.links a.ts { margin-left: auto; color: #3fd7c9; border-color: color-mix(in srgb, #3fd7c9 40%, transparent); }
@media (max-width: 420px) {
  .hero { grid-template-columns: 1fr; } .cap { align-items: flex-start; text-align: left; }
  .holder { grid-template-columns: 18px 70px minmax(0, 1fr); } .holder .share { grid-column: 2 / -1; }
}
`;
