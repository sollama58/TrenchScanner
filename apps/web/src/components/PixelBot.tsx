import { modelHue } from "../modelColor";
import type { StyleKind } from "../modelStyle";
import { botLayers, GRID_H, GRID_W } from "./botSprites";

/**
 * A model's arcade pixel bot (botSprites.ts) as an SVG that fills its box. `scanlines` lays CRT lines
 * over it, for the big places (the squad stage, the model window), not the small badges.
 * Decorative: the model's name is always written beside it.
 */
export function PixelBot({
  kind,
  name,
  scanlines = false,
  box,
}: {
  kind: StyleKind;
  name: string;
  scanlines?: boolean;
  /** Where it sits inside another SVG, in that SVG's units. */
  box?: { x: number; y: number; width: number; height: number };
}) {
  const layers = botLayers(kind, modelHue(name));
  return (
    <svg
      className="pbot"
      viewBox={`0 0 ${GRID_W} ${GRID_H}`}
      shapeRendering="crispEdges"
      aria-hidden
      {...box}
    >
      {layers.map((l, i) => (
        <g
          key={i}
          className={
            l.motion
              ? l.motion
                  .split(" ")
                  .map((m) => `pb-${m}`)
                  .join(" ")
              : undefined
          }
        >
          {l.paints.map((p) => (
            <path key={p.fill} fill={p.fill} d={p.d} />
          ))}
        </g>
      ))}
      {scanlines && (
        <g className="pb-crt">
          {Array.from({ length: GRID_H / 0.75 }, (_, i) => (
            <rect key={i} x={-1} y={i * 0.75} width={GRID_W + 2} height={0.25} />
          ))}
        </g>
      )}
    </svg>
  );
}
