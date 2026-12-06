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
  clip,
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
  shortPlace,
  simZone,
  smoothPath,
  yDomain,
  yTicks,
  type SimBandPoint,
  type SimZone,
} from "./simulator";

/**
 * The #simulator page's share image (owner ask 2026-12-05: "a share button that shares the
 * prediction path and any modified knobs"): the look-alikes' cloud and median path over 15
 * minutes, with the 2x and the stop marked, beside the odds and every knob moved, in the shared
 * branded frame (shareCard.ts).
 */
export interface SimCardData {
  band: SimBandPoint[];
  /** The typical coin's median, drawn faint when knobs are moved. */
  untouched: SimBandPoint[] | null;
  winPct: number | null;
  untouchedWinPct: number | null;
  stopPct: number | null;
  /** The 4x within 30 minutes and 10x within the hour (null when the model has no read yet). */
  win4Pct: number | null;
  win10Pct: number | null;
  /** Draws the chart in market cap from this start (the page's default view), else in multiples. */
  mcap: number | null;
  peak: { p10: number; p50: number; p90: number };
  moved: { label: string; unit: string; value: number; pct: number }[];
  lookalikes: number;
}

const CLOUD = "#3987e5";
const LINE = "#7db4f5";
const UP = "#4ade80";
const DOWN = "#ff8080";
const ZONE: Record<SimZone, string> = { mid: "#4ade80", near: "#fab219", edge: "#ff6b6b" };
const odds = (v: number | null) => (v === null ? "–" : `${v.toFixed(1)}%`);

function chart(ctx: CanvasRenderingContext2D, d: SimCardData, x0: number, x1: number) {
  const top = BODY_TOP + 8;
  const base = BODY_BOTTOM - 26;
  const left = x0 + 52;
  const right = x1 - 8;
  const cap = d.mcap !== null && d.mcap > 0 ? d.mcap : null;
  const ghost = d.untouched;
  const { lo, hi } = yDomain([d.band, ...(ghost ? [ghost] : [])]);
  const lv = (m: number) => (cap ? compactUsd(m * cap) : mult(m));
  const x = (sec: number) => left + (sec / 900) * (right - left);
  const y = (m: number) => {
    const v = Math.min(Math.log(hi), Math.max(Math.log(lo), Math.log(Math.max(m, 1e-3))));
    return base - ((v - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * (base - top);
  };
  const pts = (b: SimBandPoint[], k: keyof SimBandPoint) =>
    b.map((p) => [x(p.sec), y(p[k])] as [number, number]);

  ctx.textBaseline = "middle";
  ctx.font = `500 15px ${FONT}`;
  for (const t of cap ? mcapTicks(lo, hi, cap) : yTicks(lo, hi)) {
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
    fill("p90", "p10", 0.2, 0.08);
    fill("p75", "p25", 0.36, 0.18);
  }
  mark(2, UP, cap ? `2x · ${lv(2)}` : "2x");
  mark(0.5, DOWN, cap ? `-50% stop · ${lv(0.5)}` : "-50% stop");

  if (ghost && ghost.length > 0) {
    ctx.save();
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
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

function side(ctx: CanvasRenderingContext2D, d: SimCardData, x0: number) {
  const w = CARD_W - PAD - x0;
  const top = BODY_TOP;
  const bottom = BODY_BOTTOM;
  ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
  roundRect(ctx, x0, top, w, bottom - top, 18);
  ctx.fill();
  const ix = x0 + 22;
  const iw = w - 44;

  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = MUTED;
  ctx.font = `600 13px ${FONT}`;
  ctx.fillText("2X IN 15 MIN, BEFORE THE STOP", ix, top + 24);
  ctx.fillStyle = INK;
  ctx.font = `800 44px ${FONT}`;
  const big = odds(d.winPct);
  ctx.fillText(big, ix, top + 60);
  const bw = ctx.measureText(big).width;
  if (d.winPct !== null && d.untouchedWinPct !== null && d.moved.length > 0) {
    const delta = Math.round((d.winPct - d.untouchedWinPct) * 10) / 10;
    ctx.font = `700 16px ${FONT}`;
    ctx.fillStyle = delta > 0 ? UP : delta < 0 ? DOWN : MUTED;
    ctx.fillText(
      delta === 0 ? "no change" : `${delta > 0 ? "+" : "-"}${Math.abs(delta).toFixed(1)} pts`,
      ix + bw + 12,
      top + 64,
    );
  }
  ctx.fillStyle = INK2;
  ctx.font = `500 15px ${FONT}`;
  ctx.fillText(
    clip(
      ctx,
      `4x in 30 min ${odds(d.win4Pct)} · 10x in 1 hour ${odds(d.win10Pct)} · stop ${odds(d.stopPct)}`,
      iw,
    ),
    ix,
    top + 96,
  );

  ctx.fillStyle = "rgba(255, 255, 255, 0.1)";
  ctx.fillRect(ix, top + 118, iw, 1);
  ctx.fillStyle = MUTED;
  ctx.font = `600 13px ${FONT}`;
  ctx.fillText(d.moved.length > 0 ? "KNOBS MOVED" : "KNOBS", ix, top + 140);

  if (d.moved.length === 0) {
    ctx.fillStyle = INK2;
    ctx.font = `500 16px ${FONT}`;
    ctx.fillText("A typical coin: every knob at", ix, top + 170);
    ctx.fillText("the median of the coins we read.", ix, top + 192);
    return;
  }
  const rows = d.moved.slice(0, 6);
  const extra = d.moved.length - rows.length;
  const rowH = 26;
  rows.forEach((m, i) => {
    const cy = top + 166 + i * rowH;
    const zone = simZone(m.pct);
    ctx.fillStyle = ZONE[zone];
    ctx.beginPath();
    ctx.arc(ix + 4, cy, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = `700 15px ${FONT}`;
    const right = `${fmtKnob(m.value, m.unit)} · ${shortPlace(m.pct)}`;
    const rw = ctx.measureText(right).width;
    ctx.textAlign = "right";
    ctx.fillStyle = INK;
    ctx.fillText(right, ix + iw, cy);
    ctx.textAlign = "left";
    ctx.fillStyle = INK2;
    ctx.font = `500 15px ${FONT}`;
    ctx.fillText(clip(ctx, m.label, iw - rw - 26), ix + 16, cy);
  });
  if (extra > 0) {
    ctx.fillStyle = MUTED;
    ctx.font = `500 14px ${FONT}`;
    ctx.fillText(`and ${extra} more`, ix + 16, top + 166 + rows.length * rowH);
  }
}

export async function renderSimCard(d: SimCardData): Promise<HTMLCanvasElement> {
  const { canvas, ctx, icon } = await cardCanvas(2);
  if (!ctx) return canvas;
  const n = d.moved.length;
  frame(
    ctx,
    icon,
    n > 0 ? "How my coin would run" : "How a typical coin runs",
    n > 0
      ? `${n} knob${n === 1 ? "" : "s"} moved. The cloud is where its ${d.lookalikes} closest real look-alikes went.`
      : `The cloud is where its ${d.lookalikes} closest real look-alikes went in their first 15 minutes.`,
    {
      badge: (c, right, cy) => pill(c, right, cy, "Coin simulator"),
      footer: "Shaded: half and 8 in 10 of real look-alikes · not a pick",
      link: "trenchscanner.app",
    },
  );
  const split = CARD_W - PAD - 360;
  chart(ctx, d, PAD, split - 28);
  side(ctx, d, split);
  return canvas;
}
