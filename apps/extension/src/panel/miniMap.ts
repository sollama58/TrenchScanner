import type { OverlayBubbleMap, OverlayMiniMap, OverlaySettings, OverlayTrait } from "../shared/types";

/**
 * A card's condensed bubble map (extension redesign 2026-12-16; shown by default on every tab, the
 * full map one Expand away, user ask 2026-12-17, design "C · Ring" with its rows two to a line).
 *
 * A ring of the top holders' supply split by what marks them (the creator's, each cluster, launch
 * block 0 and 1, washed, snipers, empty and fresh wallets, exchange-funded), round the top holders
 * as bubbles in the same colours, and beside it each mark's share of supply with a thin bar. KOL
 * bundles are a total only: the scan keeps no per-holder KOL mark, so they have a row and no arc.
 * Built with DOM calls only; styled by static/cmap.css, which the panel and the coin window load.
 */

const SVG = "http://www.w3.org/2000/svg";
/** The drawing's box, in its own units; the stylesheet sizes it. */
export const RING_SIZE = 128;
const OUTER = 60;
const INNER = 47;
/** Bubbles inside the ring at most: the largest holders. */
const INSIDE = 16;

type Holder = OverlayMiniMap["holders"][number];

/** What marks a holder on the ring, one each, the riskiest first. */
export type Mark =
  "dev" | `cl${number}` | "washed" | "b0" | "b1" | "bq" | "sniper" | "empty" | "fresh" | "cex" | "plain";

/** Cluster colours, in order: clusters are numbered largest first. */
export const CLUSTER_COLORS = ["#a78bfa", "#60a5fa", "#34d399", "#fbbf24", "#22d3ee", "#f472b6"];
const COLORS: Record<Exclude<Mark, `cl${number}`>, string> & { kol: string; bundled: string } = {
  dev: "#ff4d6a",
  washed: "#e879f9",
  b0: "#ff6f91",
  b1: "#ffa3b8",
  bq: "#ff8b9d",
  sniper: "#fda4af",
  empty: "#9aa0b4",
  fresh: "#3fd7c9",
  cex: "#f2b233",
  plain: "#4a5063",
  kol: "#fb923c",
  bundled: "#c4b5fd",
};

export function markOf(holder: Holder, map: OverlayMiniMap): Mark {
  if (holder.creatorTied) return "dev";
  if (typeof holder.cluster === "number") {
    if (map.clusters[holder.cluster]?.creatorLinked) return "dev";
    return `cl${holder.cluster}`;
  }
  if (holder.trait === "washed") return "washed";
  if (holder.trait === "blockZero") return holder.block === 1 ? "b1" : holder.block === 0 ? "b0" : "bq";
  if (holder.trait === "sniper") return "sniper";
  if (holder.trait === "empty") return "empty";
  if (holder.trait === "fresh") return "fresh";
  if (holder.cex) return "cex";
  return "plain";
}

export function markColor(mark: Mark): string {
  if (mark.startsWith("cl")) {
    const i = Number(mark.slice(2));
    return CLUSTER_COLORS[i % CLUSTER_COLORS.length]!;
  }
  return COLORS[mark as Exclude<Mark, `cl${number}`>];
}

/** The ring's order: the creator's, the clusters, then the wallet types, the plain ones last. */
function markRank(mark: Mark): number {
  if (mark === "dev") return 0;
  if (mark.startsWith("cl")) return 1 + Number(mark.slice(2)) / 1000;
  return 2 + ["washed", "b0", "b1", "bq", "sniper", "empty", "fresh", "cex", "plain"].indexOf(mark);
}

/** The ring's arcs: each mark's share of supply among the map's holders, in ring order. */
export function ringArcs(map: OverlayMiniMap): { mark: Mark; pct: number }[] {
  const by = new Map<Mark, number>();
  for (const h of map.holders) {
    if (!(h.pct > 0)) continue;
    const mark = markOf(h, map);
    by.set(mark, (by.get(mark) ?? 0) + h.pct);
  }
  return [...by].map(([mark, pct]) => ({ mark, pct })).sort((a, b) => markRank(a.mark) - markRank(b.mark));
}

export interface Placed {
  x: number;
  y: number;
  r: number;
  holder: Holder;
}

/**
 * The largest holders as bubbles inside the ring, each on a spiral out from the middle at the first
 * place it fits. Areas follow the shares, scaled to fill about half the ring's hole; when one
 * doesn't fit, all are drawn smaller and placed again. Deterministic, so every redraw matches.
 */
export function packBubbles(map: OverlayMiniMap, size = RING_SIZE, hole = INNER - 4): Placed[] {
  const holders = map.holders
    .filter((x) => x.pct > 0)
    .sort((a, b) => b.pct - a.pct)
    .slice(0, INSIDE);
  const total = holders.reduce((sum, x) => sum + x.pct, 0);
  if (total <= 0) return [];
  let k = Math.sqrt((hole * hole * 0.5) / total);
  k = Math.min(k, (hole * 0.55) / Math.sqrt(holders[0]!.pct));
  let best: Placed[] = [];
  for (let attempt = 0; attempt < 8; attempt++, k *= 0.88) {
    const placed = place(holders, k, size / 2, hole);
    if (placed.length > best.length) best = placed;
    if (placed.length === holders.length) break;
  }
  return best;
}

function place(holders: Holder[], k: number, c: number, hole: number): Placed[] {
  const placed: Placed[] = [];
  for (const holder of holders) {
    const r = Math.max(1.8, Math.sqrt(holder.pct) * k);
    for (let t = 0, angle = 0; t < 4000; t++) {
      const dist = 0.6 * Math.sqrt(t);
      if (dist + r > hole) break;
      angle += 1.1 / Math.max(1, dist);
      const x = c + Math.cos(angle) * dist;
      const y = c + Math.sin(angle) * dist;
      if (placed.every((p) => Math.hypot(p.x - x, p.y - y) >= p.r + r + 0.8)) {
        placed.push({ x, y, r, holder });
        break;
      }
    }
  }
  return placed;
}

/** One row: a mark's share of supply, coloured past the reader's flag limit where it has one. */
interface Row {
  label: string;
  color: string;
  pct: number;
  limit: number | null;
  /** Drawn as a dashed ring, as its bubbles are (wallets holding nothing else). */
  hollow?: boolean;
  title: string;
}

const TRAIT_ROWS: { trait: OverlayTrait; label: string; color: string; title: string; hollow?: boolean }[] = [
  { trait: "washed", label: "Washed", color: COLORS.washed, title: "Bought back a bundle sold at launch" },
  { trait: "sniper", label: "Snipers", color: COLORS.sniper, title: "Sniper wallets" },
  {
    trait: "empty",
    label: "Empty",
    color: COLORS.empty,
    title: "Wallets holding nothing else",
    hollow: true,
  },
  { trait: "fresh", label: "Fresh", color: COLORS.fresh, title: "Fresh wallets" },
];

function traitTotals(map: OverlayMiniMap): { trait: OverlayTrait; count: number; pct: number }[] {
  if (map.totals.traits) return map.totals.traits;
  // An API before 0.23.0: the map's own holders.
  const by = new Map<OverlayTrait, { count: number; pct: number }>();
  for (const h of map.holders) {
    if (!h.trait) continue;
    const t = by.get(h.trait) ?? { count: 0, pct: 0 };
    t.count += 1;
    t.pct += h.pct;
    by.set(h.trait, t);
  }
  return [...by].map(([trait, t]) => ({ trait, ...t }));
}

function blockRows(map: OverlayMiniMap): { block: 0 | 1 | null; count: number; pct: number }[] {
  if (map.totals.blocks) return map.totals.blocks;
  const by = new Map<0 | 1 | null, { count: number; pct: number }>();
  for (const h of map.holders) {
    if (h.trait !== "blockZero") continue;
    const block = h.block ?? null;
    const t = by.get(block) ?? { count: 0, pct: 0 };
    t.count += 1;
    t.pct += h.pct;
    by.set(block, t);
  }
  return ([0, 1, null] as const).flatMap((block) => {
    const t = by.get(block);
    return t ? [{ block, ...t }] : [];
  });
}

/** The rows beside the ring, in the order they read: the totals first, then each wallet type found. */
export function mapRows(map: OverlayMiniMap, settings: OverlaySettings): Row[] {
  const { flags } = settings;
  const { totals } = map;
  const rows: Row[] = [];
  const add = (row: Omit<Row, "pct"> & { pct: number | null | undefined }) => {
    if (typeof row.pct === "number" && Number.isFinite(row.pct)) rows.push({ ...row, pct: row.pct });
  };
  add({
    label: "Dev",
    color: COLORS.dev,
    pct: totals.devTiedPct,
    limit: flags.devWalletPct.threshold,
    title: "Supply tied to the dev",
  });
  add({
    label: "Linked",
    color: CLUSTER_COLORS[0]!,
    pct: totals.linkedPct,
    limit: flags.linkedWalletPct.threshold,
    title: "Supply in linked top holders (one funder)",
  });
  add({
    label: "Bundled",
    color: COLORS.bundled,
    pct: totals.bundledPct,
    limit: flags.bundledSupplyPct.threshold,
    title: "Linked or in a KOL's bundle, each holder once",
  });
  add({
    label: "KOL",
    color: COLORS.kol,
    pct: totals.kolBundledPct,
    limit: null,
    title: "Held in KOL bundles",
  });
  for (const b of blockRows(map)) {
    const mark = b.block === 0 ? "b0" : b.block === 1 ? "b1" : "bq";
    add({
      label: b.block === null ? "Block 0/1" : `Block ${b.block}`,
      color: COLORS[mark],
      pct: b.pct,
      limit: null,
      title: `${b.count} wallet${b.count === 1 ? "" : "s"} that bought in launch block ${b.block ?? "0 or 1"}`,
    });
  }
  const traits = traitTotals(map);
  for (const r of TRAIT_ROWS) {
    const t = traits.find((x) => x.trait === r.trait);
    if (!t || t.count === 0) continue;
    add({
      label: r.label,
      color: r.color,
      pct: t.pct,
      limit: null,
      hollow: r.hollow,
      title: `${r.title}: ${t.count} wallet${t.count === 1 ? "" : "s"}`,
    });
  }
  if (totals.cexFundedPct && totals.cexFundedPct > 0)
    add({
      label: "CEX",
      color: COLORS.cex,
      pct: totals.cexFundedPct,
      limit: null,
      title: "Funded from an exchange",
    });
  return rows;
}

/** A share as the rows write it: one decimal under 10%, whole past it. */
export function pctText(pct: number): string {
  return pct < 10 ? `${Math.round(pct * 10) / 10}%` : `${Math.round(pct)}%`;
}

function levelOf(value: number | null, limit: number | null): "" | "ok" | "mid" | "hi" {
  if (value === null || limit === null) return "";
  return value > limit ? "hi" : value > limit * 0.6 ? "mid" : "ok";
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function arcPath(a: number, b: number): string {
  const c = RING_SIZE / 2;
  const p = (ang: number, rad: number) =>
    `${(c + Math.cos(ang) * rad).toFixed(2)},${(c + Math.sin(ang) * rad).toFixed(2)}`;
  const large = b - a > Math.PI ? 1 : 0;
  return `M${p(a, OUTER)} A${OUTER},${OUTER} 0 ${large} 1 ${p(b, OUTER)} L${p(b, INNER)} A${INNER},${INNER} 0 ${large} 0 ${p(a, INNER)} Z`;
}

function ring(map: OverlayMiniMap): SVGSVGElement {
  const out = svg("svg", { viewBox: `0 0 ${RING_SIZE} ${RING_SIZE}`, "aria-hidden": "true", class: "ring" });
  const c = RING_SIZE / 2;
  out.append(
    svg("circle", {
      cx: c,
      cy: c,
      r: (OUTER + INNER) / 2,
      fill: "none",
      class: "track",
      "stroke-width": OUTER - INNER,
    }),
  );
  // The arcs run clockwise from the top; the rest of the ring is supply outside the top holders.
  let at = -Math.PI / 2;
  const gap = 0.014;
  for (const { mark, pct } of ringArcs(map)) {
    const span = (Math.min(pct, 100) / 100) * Math.PI * 2;
    if (span > gap * 2) {
      const path = svg("path", { d: arcPath(at + gap, at + span - gap), fill: markColor(mark) });
      if (mark === "empty") path.setAttribute("class", "hollow");
      out.append(path);
    }
    at += span;
  }
  for (const p of packBubbles(map)) {
    const mark = markOf(p.holder, map);
    const bubble = svg("circle", {
      cx: p.x.toFixed(1),
      cy: p.y.toFixed(1),
      r: (mark === "empty" ? p.r - 0.6 : p.r).toFixed(1),
      fill: markColor(mark),
    });
    if (mark === "empty") bubble.setAttribute("class", "hollow");
    out.append(bubble);
  }
  return out;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * The card's condensed map: the ring and the rows, or a quiet line while the map is read (`map`
 * undefined) or when the coin has none yet (null). Flags' limits from the reader's settings colour
 * the rows that have one, as the card's flags are coloured.
 */
export function miniMapBox(map: OverlayMiniMap | null | undefined, settings: OverlaySettings): HTMLElement {
  // The wrapper is the size container the stylesheet's narrow layout asks about.
  const wrap = el("div", "cmap-wrap");
  const box = el("div", "cmap");
  wrap.append(box);
  if (!map || map.holders.length === 0) {
    box.classList.add("empty");
    box.append(el("span", "mnote", map === undefined ? "Reading the map…" : "No holder map yet"));
    return wrap;
  }
  const side = el("div", "cside");
  const head = el("div", "chead");
  head.append(el("span", "clabel", "Supply by mark"));
  const top = el("span", "ctop", "Top 10 ");
  const top10 = map.totals.top10Pct;
  const topValue = el(
    "b",
    levelOf(top10, settings.flags.top10HolderPct.threshold),
    top10 === null ? "–" : pctText(top10),
  );
  top.append(topValue);
  head.append(top);
  const rows = el("div", "crows");
  for (const row of mapRows(map, settings)) {
    const r = el("div", `cr ${levelOf(row.pct, row.limit)}`.trim());
    r.title = row.title;
    const dot = el("i", row.hollow ? "dot hollow" : "dot");
    dot.style.setProperty("--c", row.color);
    const bar = el("span", "cbar");
    const fill = el("i");
    // A quarter of supply fills the bar.
    fill.style.width = `${Math.min(100, Math.max(2, row.pct * 4)).toFixed(0)}%`;
    fill.style.background = row.color;
    bar.append(fill);
    r.append(dot, el("span", "cl", row.label), el("b", "", pctText(row.pct)), bar);
    rows.append(r);
  }
  side.append(head, rows);
  box.append(ring(map), side);
  return wrap;
}

/**
 * The full map condensed as the API's miniBubbleMap does it (apps/api/src/extensionBubble.ts), for
 * the lookup and the coin window, which already have the full map.
 */
export function condense(map: OverlayBubbleMap): OverlayMiniMap {
  const holders = [...map.holders].sort((a, b) => b.pct - a.pct).slice(0, 30);
  const blocks = new Map<0 | 1 | null, { count: number; pct: number }>();
  for (const h of map.holders) {
    if (h.trait !== "blockZero") continue;
    const block = h.block ?? null;
    const t = blocks.get(block) ?? { count: 0, pct: 0 };
    t.count += 1;
    t.pct += h.pct;
    blocks.set(block, t);
  }
  const { linkedPct, bundledPct, kolBundledPct, top10Pct, devTiedPct, cexFundedPct, traits } = map.totals;
  return {
    readAt: map.readAt,
    holders: holders.map(({ pct, cluster, trait, block, cex, creatorTied }) => ({
      pct,
      cluster,
      trait,
      block: block ?? null,
      cex,
      creatorTied,
    })),
    clusters: map.clusters.map(({ pct, creatorLinked }) => ({ pct, creatorLinked })),
    totals: {
      linkedPct,
      bundledPct,
      kolBundledPct,
      top10Pct,
      devTiedPct,
      cexFundedPct,
      traits,
      blocks: ([0, 1, null] as const).flatMap((block) => {
        const t = blocks.get(block);
        return t ? [{ block, count: t.count, pct: Math.round(t.pct * 100) / 100 }] : [];
      }),
    },
  };
}
