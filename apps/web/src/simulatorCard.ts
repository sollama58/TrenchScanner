import {
  BODY_BOTTOM,
  BODY_TOP,
  CARD_W,
  FONT,
  INK,
  INK2,
  MUTED,
  PAD,
  cardCanvas,
  frame,
  pill,
  roundRect,
} from "./shareCard";
import {
  bandPath,
  clock,
  compactUsd,
  mcapTicks,
  fmtKnob,
  mult,
  simZone,
  smoothPath,
  yDomain,
  yTicks,
  type SimBandPoint,
  type SimZone,
} from "./simulator";

/**
 * The #simulator page's share image (owner ask 2026-12-05: "a share button that shares the
 * prediction path and any modified knobs"). Laid out again on 2026-12-06 ("the chart should take
 * up the whole horizontal space, the legend underneath; for the stats just the peak and its range,
 * or market cap when that is charted; for the knobs just the short name and what the user set"):
 * the headline is the median 15-minute peak with its 10th to 90th percentile range, the chart runs
 * the card's full width, then a legend row and a row of chips for the knobs moved.
 */
export interface SimCardData {
  band: SimBandPoint[];
  /** The typical coin's median, drawn faint when knobs are moved. */
  untouched: SimBandPoint[] | null;
  /** Draws the chart in market cap from this start (the page's default view), else in multiples. */
  mcap: number | null;
  /** The 15-minute peak's 10th, 50th and 90th percentile among the look-alikes, as multiples. */
  peak: { p10: number; p50: number; p90: number };
  moved: { short: string; unit: string; value: number; pct: number }[];
  lookalikes: number;
}

const CLOUD = "#3987e5";
const LINE = "#7db4f5";
const UP = "#4ade80";
const DOWN = "#ff8080";
const GHOST = "rgba(255, 255, 255, 0.45)";
const ZONE: Record<SimZone, string> = { mid: "#4ade80", near: "#fab219", edge: "#ff6b6b" };

/** The chart's box: the full body width, leaving room under it for the legend and the chips. */
const TOP = BODY_TOP + 6;
const BASE = BODY_TOP + 196;
const LEGEND_Y = BASE + 50;
const CHIPS_Y = BODY_BOTTOM - 16;

function chart(ctx: CanvasRenderingContext2D, d: SimCardData) {
  const top = TOP;
  const base = BASE;
  const cap = d.mcap !== null && d.mcap > 0 ? d.mcap : null;
  const ghost = d.untouched;
  const { lo, hi } = yDomain([d.band, ...(ghost ? [ghost] : [])]);
  const lv = (m: number) => (cap ? compactUsd(m * cap) : mult(m));
  const ticks = cap ? mcapTicks(lo, hi, cap) : yTicks(lo, hi);
  ctx.font = `500 15px ${FONT}`;
  const tickW = Math.max(...ticks.map((t) => ctx.measureText(cap ? compactUsd(t * cap) : `${t}x`).width), 20);
  const left = PAD + tickW + 12;
  const right = CARD_W - PAD;
  const x = (sec: number) => left + (sec / 900) * (right - left);
  const y = (m: number) => {
    const v = Math.min(Math.log(hi), Math.max(Math.log(lo), Math.log(Math.max(m, 1e-3))));
    return base - ((v - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * (base - top);
  };
  const pts = (b: SimBandPoint[], k: keyof SimBandPoint) =>
    b.map((p) => [x(p.sec), y(p[k])] as [number, number]);
  ctx.textBaseline = "middle";
  ctx.font = `500 15px ${FONT}`;
  for (const t of ticks) {
    ctx.strokeStyle = !cap && t === 1 ? "rgba(255, 255, 255, 0.22)" : "rgba(255, 255, 255, 0.07)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left, y(t));
    ctx.lineTo(right, y(t));
    ctx.stroke();
    ctx.fillStyle = MUTED;
    ctx.textAlign = "right";
    ctx.fillText(cap ? compactUsd(t * cap) : `${t}x`, left - 10, y(t));
  }
  ctx.textBaseline = "top";
  for (const s of [0, 300, 600, 900]) {
    ctx.fillStyle = MUTED;
    ctx.textAlign = s === 0 ? "left" : s === 900 ? "right" : "center";
    ctx.fillText(s === 0 ? "Decision" : `${s / 60} min`, x(s), base + 10);
  }

  // The 2x and the stop.
  const mark = (m: number, color: string, label: string) => {
    ctx.save();
    ctx.setLineDash([7, 6]);
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.75;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(left, y(m));
    ctx.lineTo(right, y(m));
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = color;
    ctx.font = `700 14px ${FONT}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(label, left + 8, y(m) - 4);
  };

  // The cloud: 10-90% faint, 25-75% stronger, as the page draws it.
  const fill = (upper: keyof SimBandPoint, lower: keyof SimBandPoint, a: number, b: number) => {
    const g = ctx.createLinearGradient(0, top, 0, base);
    g.addColorStop(0, `rgba(57, 135, 229, ${a})`);
    g.addColorStop(1, `rgba(57, 135, 229, ${b})`);
    ctx.fillStyle = g;
    ctx.fill(new Path2D(bandPath(pts(d.band, upper), pts(d.band, lower))));
  };
  if (d.band.length > 0) {
    fill("p90", "p10", 0.13, 0.05);
    fill("p75", "p25", 0.36, 0.18);
  }
  mark(2, UP, cap ? `2x · ${lv(2)}` : "2x");
  mark(0.5, DOWN, cap ? `-50% stop · ${lv(0.5)}` : "-50% stop");

  if (ghost && ghost.length > 0) {
    ctx.save();
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = GHOST;
    ctx.lineWidth = 2;
    ctx.stroke(new Path2D(smoothPath(pts(ghost, "p50"))));
    ctx.restore();
  }
  if (d.band.length > 0) {
    ctx.save();
    ctx.shadowColor = CLOUD;
    ctx.shadowBlur = 14;
    ctx.strokeStyle = LINE;
    ctx.lineWidth = 3.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke(new Path2D(smoothPath(pts(d.band, "p50"))));
    ctx.restore();
    const end = d.band[d.band.length - 1]!;
    ctx.fillStyle = LINE;
    ctx.beginPath();
    ctx.arc(x(end.sec), y(end.p50), 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#0c0d12";
    ctx.lineWidth = 2.5;
    ctx.stroke();
    // The median's level at 15 minutes, above the dot.
    ctx.font = `800 17px ${FONT}`;
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillStyle = INK;
    ctx.fillText(`${lv(end.p50)} at ${clock(end.sec)}`, x(end.sec) - 4, y(end.p50) - 12);
  }
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}

/** One legend entry: a swatch drawn by `mark`, then its words. Returns the x after it. */
function legendItem(
  ctx: CanvasRenderingContext2D,
  x: number,
  cy: number,
  text: string,
  mark: (x: number, cy: number) => void,
): number {
  mark(x, cy);
  ctx.fillStyle = INK2;
  ctx.font = `500 15px ${FONT}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 34, cy);
  return x + 34 + ctx.measureText(text).width + 28;
}

function legend(ctx: CanvasRenderingContext2D, d: SimCardData) {
  const cy = LEGEND_Y;
  const line = (color: string, width: number, dash: number[]) => (x: number, y: number) => {
    ctx.save();
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = dash.length > 0 ? "butt" : "round";
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 24, y);
    ctx.stroke();
    ctx.restore();
  };
  const swatch = (alpha: number) => (x: number, y: number) => {
    ctx.fillStyle = `rgba(57, 135, 229, ${alpha})`;
    roundRect(ctx, x, y - 8, 24, 16, 4);
    ctx.fill();
  };
  let x = PAD;
  x = legendItem(ctx, x, cy, "Median path", line(LINE, 3.5, []));
  x = legendItem(ctx, x, cy, "Half of look-alikes", swatch(0.42));
  x = legendItem(ctx, x, cy, "8 in 10", swatch(0.14));
  if (d.untouched && d.untouched.length > 0) {
    legendItem(ctx, x, cy, "Typical coin", line(GHOST, 2, [6, 4]));
  }
  ctx.textAlign = "right";
  ctx.fillStyle = MUTED;
  ctx.font = `500 15px ${FONT}`;
  ctx.fillText(`${d.lookalikes} closest real coins`, CARD_W - PAD, cy);
}

/** The knobs moved, as chips: a zone dot, the short name, the value set. */
function chips(ctx: CanvasRenderingContext2D, d: SimCardData) {
  const cy = CHIPS_Y;
  const h = 34;
  const maxX = CARD_W - PAD;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  if (d.moved.length === 0) {
    ctx.fillStyle = INK2;
    ctx.font = `500 16px ${FONT}`;
    ctx.fillText("Every knob at the median of the coins we read.", PAD, cy);
    return;
  }
  const label = "SET";
  ctx.fillStyle = MUTED;
  ctx.font = `700 13px ${FONT}`;
  ctx.fillText(label, PAD, cy);
  let x = PAD + ctx.measureText(label).width + 14;
  const measure = (m: SimCardData["moved"][number]) => {
    ctx.font = `500 15px ${FONT}`;
    const nw = ctx.measureText(m.short).width;
    ctx.font = `750 15px ${FONT}`;
    const vw = ctx.measureText(fmtKnob(m.value, m.unit)).width;
    return { nw, vw, w: 14 + 8 + 8 + nw + 8 + vw + 14 };
  };
  const moreW = (n: number) => {
    ctx.font = `600 15px ${FONT}`;
    return ctx.measureText(`+${n} more`).width + 28;
  };
  let shown = 0;
  for (const m of d.moved) {
    const { nw, w } = measure(m);
    const left = d.moved.length - shown - 1;
    const reserve = left > 0 ? moreW(left) + 8 : 0;
    if (x + w + reserve > maxX) break;
    ctx.fillStyle = "rgba(255, 255, 255, 0.07)";
    roundRect(ctx, x, cy - h / 2, w, h, h / 2);
    ctx.fill();
    ctx.fillStyle = ZONE[simZone(m.pct)];
    ctx.beginPath();
    ctx.arc(x + 18, cy, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = INK2;
    ctx.font = `500 15px ${FONT}`;
    ctx.fillText(m.short, x + 30, cy);
    ctx.fillStyle = INK;
    ctx.font = `750 15px ${FONT}`;
    ctx.fillText(fmtKnob(m.value, m.unit), x + 30 + nw + 8, cy);
    x += w + 8;
    shown += 1;
  }
  const rest = d.moved.length - shown;
  if (rest > 0) {
    const w = moreW(rest);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1;
    roundRect(ctx, x + 0.5, cy - h / 2 + 0.5, w - 1, h - 1, h / 2);
    ctx.stroke();
    ctx.fillStyle = MUTED;
    ctx.font = `600 15px ${FONT}`;
    ctx.fillText(`+${rest} more`, x + 14, cy);
  }
}

export async function renderSimCard(d: SimCardData): Promise<HTMLCanvasElement> {
  const { canvas, ctx, icon } = await cardCanvas(2);
  if (!ctx) return canvas;
  const cap = d.mcap !== null && d.mcap > 0 ? d.mcap : null;
  const lv = (m: number) => (cap ? compactUsd(m * cap) : mult(m));
  const who = d.moved.length > 0 ? "My coin" : "A typical coin";
  frame(
    ctx,
    icon,
    `${who} peaks at ${lv(d.peak.p50)} in 15 minutes`,
    cap
      ? `From ${compactUsd(cap)}, most of its look-alikes peaked between ${lv(d.peak.p10)} and ${lv(d.peak.p90)}.`
      : `Most of its look-alikes peaked between ${lv(d.peak.p10)} and ${lv(d.peak.p90)}.`,
    {
      badge: (c, right, cy) => pill(c, right, cy, "Coin simulator"),
      footer: "Real look-alike coins, not a pick",
      link: "trenchscanner.app",
    },
  );
  chart(ctx, d);
  legend(ctx, d);
  chips(ctx, d);
  return canvas;
}
