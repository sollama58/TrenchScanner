import type { OverlayMiniMap, OverlaySettings } from "../shared/types";

/**
 * An alert card's mini bubble map (extension redesign, user pick 2026-12-16: "a mini condensed
 * bubblemap of the token" where the HUD mockup had the AI's verdict). The top holders as bubbles
 * sized by their share, coloured as the site's map colours them (a cluster in its own colour, the
 * creator's red, exchange-funded gold, block-zero and snipers pink, fresh wallets teal), with the
 * headline totals beside it. A click on the card opens the full map. Built with DOM calls only.
 */

const SVG = "http://www.w3.org/2000/svg";
/** The drawing's box, in its own units; the stylesheet sizes it. */
export const MINI_W = 132;
export const MINI_H = 76;
const PAD = 2;

/** Cluster colours, in order: clusters are numbered largest first. */
const CLUSTER_COLORS = ["#a78bfa", "#60a5fa", "#f472b6", "#34d399", "#fbbf24", "#22d3ee"];
const CREATOR = "#ff4d6a";
const CEX = "#f2b233";
const EARLY = "#ff8b9d";
const FRESH = "#3fd7c9";
const PLAIN = "#596072";

type Holder = OverlayMiniMap["holders"][number];

export function bubbleColor(holder: Holder, map: OverlayMiniMap): string {
  if (holder.creatorTied) return CREATOR;
  if (typeof holder.cluster === "number") {
    if (map.clusters[holder.cluster]?.creatorLinked) return CREATOR;
    return CLUSTER_COLORS[holder.cluster % CLUSTER_COLORS.length]!;
  }
  if (holder.cex) return CEX;
  if (holder.trait === "blockZero" || holder.trait === "sniper" || holder.trait === "washed") return EARLY;
  if (holder.trait === "fresh") return FRESH;
  return PLAIN;
}

export interface Placed {
  x: number;
  y: number;
  r: number;
  holder: Holder;
}

/**
 * The bubbles, largest first, each on a spiral out from the middle at the first place it fits
 * without touching one already placed. Areas follow the shares, scaled so the bubbles fill about
 * two fifths of the box; when one doesn't fit, every bubble is drawn smaller and placed again, so
 * a coin with a few big holders still shows them all. Deterministic, so a redraw every poll draws
 * the same picture.
 */
export function packBubbles(map: OverlayMiniMap, w = MINI_W, h = MINI_H): Placed[] {
  const holders = map.holders.filter((x) => x.pct > 0).sort((a, b) => b.pct - a.pct);
  const total = holders.reduce((sum, x) => sum + x.pct, 0);
  if (total <= 0) return [];
  let k = Math.sqrt((w * h * 0.42) / (Math.PI * total));
  // The largest bubble fits the box's height.
  k = Math.min(k, (h / 2 - PAD - 1) / Math.sqrt(holders[0]!.pct));
  let best: Placed[] = [];
  for (let attempt = 0; attempt < 6; attempt++, k *= 0.85) {
    const placed = place(holders, k, w, h);
    if (placed.length > best.length) best = placed;
    if (placed.length === holders.length) break;
  }
  return best;
}

function place(holders: Holder[], k: number, w: number, h: number): Placed[] {
  const placed: Placed[] = [];
  for (const holder of holders) {
    const r = Math.max(1.6, Math.sqrt(holder.pct) * k);
    // A spiral whose turns stay about a pixel apart along its length, stretched to the box's shape.
    for (let t = 0, angle = 0; t < 4000; t++) {
      const dist = 0.9 * Math.sqrt(t);
      angle += 1.1 / Math.max(1, dist);
      const x = w / 2 + Math.cos(angle) * dist * (w / h);
      const y = h / 2 + Math.sin(angle) * dist;
      if (dist > w) break;
      if (x - r < PAD || x + r > w - PAD || y - r < PAD || y + r > h - PAD) continue;
      if (placed.every((p) => Math.hypot(p.x - x, p.y - y) >= p.r + r + 0.8)) {
        placed.push({ x, y, r, holder });
        break;
      }
    }
  }
  return placed;
}

function stat(label: string, value: number | null, limit: number | null): HTMLElement {
  const row = document.createElement("div");
  row.className = "ms";
  const level =
    value === null || limit === null ? "" : value > limit ? "hi" : value > limit * 0.6 ? "mid" : "ok";
  if (level) row.classList.add(level);
  const l = document.createElement("span");
  l.textContent = label;
  const r = document.createElement("b");
  r.textContent = value === null ? "–" : `${Math.round(value)}%`;
  row.append(l, r);
  return row;
}

/**
 * The card's mini map box: the bubbles and the totals, or a quiet line while the map is read
 * (`map` undefined) or when the coin has none yet (null). Flags' limits from the reader's settings
 * colour the totals as the card's flags are coloured.
 */
export function miniMapBox(map: OverlayMiniMap | null | undefined, settings: OverlaySettings): HTMLElement {
  const box = document.createElement("div");
  box.className = "mini";
  box.title = "Open the bubble map";
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${MINI_W} ${MINI_H}`);
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("bubbles");
  const side = document.createElement("div");
  side.className = "mstats";
  if (!map || map.holders.length === 0) {
    box.classList.add("empty");
    const note = document.createElement("span");
    note.className = "mnote";
    note.textContent = map === undefined ? "Reading the map…" : "No holder map yet";
    side.append(note);
    box.append(svg, side);
    return box;
  }
  for (const p of packBubbles(map)) {
    const c = document.createElementNS(SVG, "circle");
    c.setAttribute("cx", p.x.toFixed(1));
    c.setAttribute("cy", p.y.toFixed(1));
    c.setAttribute("r", p.r.toFixed(1));
    c.setAttribute("fill", bubbleColor(p.holder, map));
    svg.append(c);
  }
  const { flags } = settings;
  side.append(
    stat("Linked", map.totals.linkedPct, flags.linkedWalletPct.threshold),
    stat("Bundled", map.totals.bundledPct, flags.bundledSupplyPct.threshold),
    stat("Top 10", map.totals.top10Pct, flags.top10HolderPct.threshold),
    stat("Dev tied", map.totals.devTiedPct, flags.devWalletPct.threshold),
  );
  box.append(svg, side);
  return box;
}
