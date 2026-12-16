import { botLayers, GRID_H, GRID_W } from "../components/botSprites";
import { modelHue } from "../modelColor";
import { STYLES, type StyleKind } from "../modelStyle";

/**
 * The models' arcade pixel bots for the browser extension's panel (extension redesign, user ask
 * 2026-12-16: "uses the sprites"), drawn with DOM calls as components/PixelBot.tsx draws them with
 * React, from the same drawings and the model's own hue. Bundled into the panel by
 * apps/extension/build.mjs's "@site/pixelBot" alias; the panel's stylesheet carries the motion
 * classes (pb-*) from models.css.
 */
const SVG = "http://www.w3.org/2000/svg";
const KINDS = new Set<string>(STYLES.map((s) => s.kind));

/** A style kind the API named, or a Pattern Finder for one this build doesn't know. */
function kindOf(kind: string | null | undefined): StyleKind {
  return kind && KINDS.has(kind) ? (kind as StyleKind) : "pattern";
}

/** The style's name, "Sharpshooter", for a label beside the bot. */
export function styleName(kind: string | null | undefined): string {
  const k = kindOf(kind);
  return STYLES.find((s) => s.kind === k)!.name;
}

/** The model's hue in degrees, from its name, as the site colours it. */
export function botHue(name: string): number {
  return modelHue(name);
}

/** The bot for a style in the model's hue, as an SVG that fills its box. Decorative. */
export function pixelBot(kind: string | null | undefined, name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "pbot");
  svg.setAttribute("viewBox", `0 0 ${GRID_W} ${GRID_H}`);
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("aria-hidden", "true");
  for (const layer of botLayers(kindOf(kind), modelHue(name))) {
    const g = document.createElementNS(SVG, "g");
    if (layer.motion)
      g.setAttribute(
        "class",
        layer.motion
          .split(" ")
          .map((m) => `pb-${m}`)
          .join(" "),
      );
    for (const paint of layer.paints) {
      const path = document.createElementNS(SVG, "path");
      path.setAttribute("fill", paint.fill);
      path.setAttribute("d", paint.d);
      g.append(path);
    }
    svg.append(g);
  }
  return svg;
}
