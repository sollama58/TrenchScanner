import type { CSSProperties } from "react";
import { modelHue } from "../modelColor";
import type { StyleKind } from "../modelStyle";
import { PixelBot } from "./PixelBot";

/**
 * A model's character (Models page redesign, user ask 2026-12-08: "each model should have its own
 * square/icon/character that describes its methodology/trading style"): a rounded tile in the
 * model's own hue with its style's arcade pixel bot standing in it (user pick 2026-12-08,
 * PixelBot.tsx). Decorative: the style's name is always written beside it.
 */
export function ModelBadge({ kind, name, size = 48 }: { kind: StyleKind; name: string; size?: number }) {
  const hue = modelHue(name);
  return (
    <span
      className="mbadge"
      aria-hidden
      // --bs lets a stylesheet shrink the tile (the Models tab's phone layout) without a prop.
      style={
        {
          "--h": hue,
          width: `var(--bs, ${size}px)`,
          height: `var(--bs, ${size}px)`,
          borderRadius: `calc(var(--bs, ${size}px) * 0.26)`,
        } as CSSProperties
      }
    >
      <PixelBot kind={kind} name={name} />
    </span>
  );
}
