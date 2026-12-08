import type { CSSProperties } from "react";
import { modelHue } from "../modelColor";
import type { StyleKind } from "../modelStyle";
import { PixelBot } from "./PixelBot";

/**
 * A model's character, large and alive, for the top of its window (user decision 2026-12-08,
 * design H "Player card"): its style's pixel bot (PixelBot.tsx) on a tile in the model's own hue that floats, with
 * rings pulsing out and dots orbiting. models.css holds the motion and stills it under
 * prefers-reduced-motion. Decorative: the name and style are written beside it.
 */
export function ModelCharacter({ kind, name, size = 200 }: { kind: StyleKind; name: string; size?: number }) {
  return (
    <span
      className="mchar"
      aria-hidden
      style={{ "--h": modelHue(name), width: size, height: size } as CSSProperties}
    >
      <svg viewBox="0 0 200 200">
        <circle className="mchar-glow" cx="100" cy="100" r="96" />
        <circle className="mchar-ring" cx="100" cy="100" r="52" />
        <circle className="mchar-ring late" cx="100" cy="100" r="52" />
        <g className="mchar-orbit">
          <circle cx="100" cy="14" r="3.5" />
          <circle cx="186" cy="100" r="2.2" opacity="0.7" />
          <circle cx="39" cy="161" r="2.8" opacity="0.5" />
        </g>
        <g className="mchar-float">
          <rect className="mchar-tile" x="56" y="56" width="88" height="88" rx="24" />
          <PixelBot kind={kind} name={name} scanlines box={{ x: 58, y: 62, width: 84, height: 76 }} />
        </g>
      </svg>
    </span>
  );
}
