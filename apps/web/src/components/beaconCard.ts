import { modelHue } from "../modelColor";
import type { StyleKind } from "../modelStyle";
import { botLayers, GRID_H, GRID_W } from "./botSprites";
import { CARD_H, CARD_W, FONT, PAD, frame } from "../shareCard";

/**
 * The Lighthouse's share images in the Beacon frame (user pick 2026-12-10): the shared branded
 * frame (shareCard.ts) over a night sky with the lighthouse's beam across it and a strip of sea
 * under the footer, and one of the pixel bots standing beside the link as the chapter's keeper.
 * The bot is decoration, picked from the card's title so a card always gets the same one.
 */

const KEEPERS: readonly { kind: StyleKind; name: string }[] = [
  { kind: "hunter", name: "Momentum" },
  { kind: "safe", name: "Safe" },
  { kind: "sniper", name: "Sharp" },
  { kind: "pattern", name: "Order Flow" },
  { kind: "hype", name: "Gems" },
  { kind: "team", name: "Agreement" },
  { kind: "crowd", name: "Consensus" },
  { kind: "rocket", name: "Moonshot" },
];

function keeperFor(title: string) {
  let h = 0;
  for (let i = 0; i < title.length; i++) h = (h * 31 + title.charCodeAt(i)) >>> 0;
  return KEEPERS[h % KEEPERS.length]!;
}

/** The night sky, the beam from the top right corner, a few stars and the sea under the footer. */
export function beaconBackdrop(ctx: CanvasRenderingContext2D) {
  const W = CARD_W;
  const H = CARD_H;
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, "#050913");
  sky.addColorStop(1, "#13203f");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 70; i++) {
    ctx.fillStyle = `rgba(255, 255, 255, ${((i * 37) % 10) / 28})`;
    ctx.fillRect((i * 263) % W, (i * 151) % (H * 0.6), 2, 2);
  }
  const bx = W - 30;
  const by = 30;
  const beam = ctx.createRadialGradient(bx, by, 0, bx, by, W * 0.95);
  beam.addColorStop(0, "rgba(255, 211, 107, 0.22)");
  beam.addColorStop(1, "rgba(255, 211, 107, 0)");
  ctx.fillStyle = beam;
  ctx.beginPath();
  ctx.moveTo(bx, by);
  ctx.lineTo(-W * 0.2, H * 0.12);
  ctx.lineTo(-W * 0.2, H * 0.7);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "rgba(19, 38, 90, 0.55)";
  ctx.beginPath();
  ctx.moveTo(0, H - 26);
  for (let x = 0; x <= W; x += 60) ctx.quadraticCurveTo(x + 30, H - 34, x + 60, H - 26);
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fill();
}

/** A bot's layers drawn as pixels, `size` wide, with its top left at (x, y). */
export function drawBot(
  ctx: CanvasRenderingContext2D,
  kind: StyleKind,
  name: string,
  x: number,
  y: number,
  size: number,
) {
  if (typeof Path2D !== "function") return;
  const k = size / GRID_W;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(k, k);
  for (const layer of botLayers(kind, modelHue(name))) {
    for (const p of layer.paints) {
      ctx.fillStyle = p.fill;
      ctx.fill(new Path2D(p.d));
    }
  }
  ctx.restore();
}

/** shareCard's frame in the Beacon dress: the night backdrop, then a keeper bot beside the link. */
export function beaconFrame(...args: Parameters<typeof frame>) {
  const [ctx, icon, title, sub, opts] = args;
  frame(ctx, icon, title, sub, { ...opts, backdrop: beaconBackdrop });
  ctx.save();
  ctx.font = `700 22px ${FONT}`;
  const linkW = ctx.measureText(opts.link).width;
  ctx.restore();
  const size = 46;
  const bot = keeperFor(title);
  drawBot(
    ctx,
    bot.kind,
    bot.name,
    CARD_W - PAD - linkW - 14 - size,
    CARD_H - 44 - (size * GRID_H) / GRID_W / 2 - 4,
    size,
  );
}
