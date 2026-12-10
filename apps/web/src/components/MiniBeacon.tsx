import type { ReactNode } from "react";
import "./miniBeacon.css";

/** Where the band's stars sit: [x, y, twinkle seconds]. */
const BAND_STARS = Array.from(
  { length: 18 },
  (_, i) => [(i * 53) % 300, 4 + ((i * 29) % 36), 2 + (i % 4)] as const,
);

/**
 * A lighthouse the size of an icon with its beam sweeping: the Live tab's Trench stats card and
 * its dropdown (user ask 2026-12-10, "upgrade the mini-lighthouse").
 */
export function MiniBeacon({ size = 16 }: { size?: number }) {
  return (
    <svg className="mini-beacon" width={size * 1.6} height={size} viewBox="0 0 32 20" aria-hidden="true">
      <g className="mini-beacon-beam">
        <path d="M21 6 L2 1 L2 11 Z" fill="currentColor" opacity=".45" />
      </g>
      <path d="M18.5 19 L19.6 8 H22.4 L23.5 19 Z" fill="#e9e2d0" />
      <path d="M19.2 12 H22.8 L23 14 H19 Z" fill="#d64b1c" />
      <rect x="19.4" y="4.6" width="3.2" height="3.2" rx=".6" fill="#ffd36b" className="mini-beacon-lamp" />
      <path d="M19 4.8 L21 2.6 L23 4.8Z" fill="#d64b1c" />
    </svg>
  );
}

/** The dropdown's header band: a strip of night sea with the lighthouse and its turning beam. */
export function MiniBeaconBand({ children }: { children: ReactNode }) {
  return (
    <div className="mini-beacon-band">
      <svg
        className="mini-beacon-scene"
        viewBox="0 0 360 64"
        preserveAspectRatio="xMaxYMax meet"
        aria-hidden="true"
      >
        {BAND_STARS.map(([x, y, d], i) => (
          <circle
            key={i}
            className="mini-star"
            style={{ animationDuration: `${d}s` }}
            cx={x}
            cy={y}
            r=".8"
            fill="#fff"
          />
        ))}
        <defs>
          <linearGradient id="mini-band-beam" x1="1" x2="0">
            <stop offset="0" stopColor="#ffd36b" stopOpacity=".5" />
            <stop offset="1" stopColor="#ffd36b" stopOpacity="0" />
          </linearGradient>
        </defs>
        <g className="mini-band-beam">
          <path d="M318 16 L-20 0 L-20 40 Z" fill="url(#mini-band-beam)" />
        </g>
        <path d="M309 58 L313 18 H323 L327 58 Z" fill="#e9e2d0" />
        <path d="M311.5 34 H324.5 L325.3 41 H310.7 Z" fill="#d64b1c" />
        <rect x="312" y="12" width="12" height="8" rx="1.5" fill="#ffd36b" />
        <circle className="mini-flash" cx="318" cy="16" r="10" fill="#ffd36b" opacity=".5" />
        <path d="M311 12 L318 6 L325 12Z" fill="#d64b1c" />
        <path d="M220 58 Q240 54 260 58 T300 58 T340 58 T360 58 V64 H220Z" fill="#13265a" />
      </svg>
      <div className="mini-beacon-text">{children}</div>
    </div>
  );
}
