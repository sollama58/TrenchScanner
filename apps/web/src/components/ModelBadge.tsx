import type { CSSProperties, ReactNode } from "react";
import { modelHue } from "../modelColor";
import type { StyleKind } from "../modelStyle";

/**
 * A model's character (Models page redesign, user ask 2026-12-08: "each model should have its own
 * square/icon/character that describes its methodology/trading style"): a rounded tile in the
 * model's own hue with its style's glyph. Decorative: the style's name is always written beside it.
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
      <svg viewBox="0 0 24 24">{GLYPHS[kind]}</svg>
    </span>
  );
}

export const GLYPHS: Record<StyleKind, ReactNode> = {
  net: (
    <>
      <path d="M3 6c3-2.5 15-2.5 18 0M3 6l4 14M21 6l-4 14M7 20h10M4.6 12.5h14.8M9.3 4.6 10 20M14.7 4.6 14 20" />
      <circle cx="12" cy="15" r="1.6" className="fill" />
    </>
  ),
  sniper: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3.2" />
      <path d="M12 1.5v5M12 17.5v5M1.5 12h5M17.5 12h5" />
    </>
  ),
  hunter: <path d="M4 14l8-8 8 8M4 20l8-8 8 8M12 2v2" />,
  rocket: (
    <>
      <path d="M14.5 3.5c3.5 0 6 2.5 6 6-1.8 4-5.5 7.5-8.5 8.5l-5.5-5.5c1-3 4.5-6.7 8-9z" />
      <circle cx="15" cy="9" r="1.8" />
      <path d="M7 13.5 3.5 13l3-4h4M10.5 17l.5 3.5 4-3v-4M5.5 18.5 3 21" />
    </>
  ),
  pattern: <path d="M12 2.5 5.5 11h3.2L5 16.5h14L15.3 11h3.2zM12 16.5v5M9 21.5h6" />,
  crowd: <path d="M7 4 2.5 12h9zM7 12v4M17 4l-4.5 8h9zM17 12v4M12 9l-5 9h10zM12 18v3.5" />,
  team: (
    <>
      <circle cx="12" cy="7" r="3" />
      <circle cx="5.5" cy="11" r="2.5" />
      <circle cx="18.5" cy="11" r="2.5" />
      <path d="M6 21c0-3.6 2.7-6 6-6s6 2.4 6 6M1.5 18.5c.4-2 2-3.3 4-3.3M22.5 18.5c-.4-2-2-3.3-4-3.3" />
    </>
  ),
  filter: <path d="M4 21V9a8 8 0 0 1 16 0v12M8 21v-9M16 21v-9M2.5 21h19M8 12h8" />,
  rules: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2.5" />
      <path d="m7.5 8 1.5 1.5 2.5-3M13.5 8.5H17M7.5 14l1.5 1.5 2.5-3M13.5 14.5H17" />
    </>
  ),
  hype: (
    <path d="M3 5.5c3-1.5 6-1.5 9 .5 3-2 6-2 9-.5V19c-3-1.5-6-1.5-9 .5-3-2-6-2-9-.5zM12 6v13.5M6 9.5h3M15 9.5h3M6 13h3M15 13h3" />
  ),
  formula: <path d="M18 4.5H6l6.5 7.5L6 19.5h12" />,
  safe: <path d="M12 2.5 4.5 5.5v6c0 4.6 3.2 8.4 7.5 10 4.3-1.6 7.5-5.4 7.5-10v-6zM8.5 12l2.5 2.5 4.5-5" />,
};
