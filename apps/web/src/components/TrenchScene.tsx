import type { CSSProperties } from "react";
import { useMediaQuery } from "../hooks";
import { PixelBot } from "./PixelBot";
import "./trenchScene.css";

/**
 * The home page's moving picture (user ask 2026-12-09): new coins roll in on a belt, two guard bots
 * drop the rugs through a trapdoor, the model bots alert on the rest, and the alerted coins moon,
 * each its own way (a rocket, bouncing, spinning up, growing big). Pixel art on a 1-unit grid,
 * drawn crisp at any size; every part runs on one 16 s loop (trenchScene.css), each coin offset by
 * its own delay. Decorative: the captions under it say the same in words.
 */

export const SCENE_W = 160;
export const SCENE_H = 68;
/** On a phone the sky is cut down, so the belt and its bots draw larger. */
const PHONE_SKY = 14;
/** The belt's top: where coins roll and bots stand. */
const FLOOR = 56;

type Paint = { fill: string; d: string };

/** Pixel rows to one path per colour ('.' is empty), drawn from (x, y). */
export function pixels(rows: readonly string[], colors: Record<string, string>, x = 0, y = 0): Paint[] {
  const byColor = new Map<string, string>();
  rows.forEach((row, r) => {
    [...row].forEach((ch, c) => {
      const fill = colors[ch];
      if (!fill) return;
      byColor.set(fill, `${byColor.get(fill) ?? ""}M${x + c} ${y + r}h1v1h-1z`);
    });
  });
  return [...byColor].map(([fill, d]) => ({ fill, d }));
}

function Art({
  rows,
  colors,
  x = 0,
  y = 0,
}: {
  rows: readonly string[];
  colors: Record<string, string>;
  x?: number;
  y?: number;
}) {
  return (
    <>
      {pixels(rows, colors, x, y).map((p) => (
        <path key={p.fill} fill={p.fill} d={p.d} />
      ))}
    </>
  );
}

const COIN = ["..oooo..", ".obbbbo.", "obwbbbso", "obbbbbso", "obbbbbso", "obbbbsso", ".osssso.", "..oooo.."];
/** A rug: the same coin, cracked. */
const RUG = ["..oooo..", ".obbobo.", "obwbobso", "obbobbso", "obobbbso", "obbobsso", ".osssso.", "..oooo.."];

const coinColors = (body: string, shade: string) => ({ o: "#120f08", b: body, s: shade, w: "#fff6d8" });
const GOLD = coinColors("#f2b233", "#b97c0d");
const TEAL = coinColors("#3fd6c2", "#1d8f84");
const PINK = coinColors("#f472b6", "#b0407e");
const VIOLET = coinColors("#a78bfa", "#6d4fd0");
const MURK = coinColors("#7d8a4a", "#4c5629");

const FLAME = [".yy.", "yrry", ".rr."];
const FLAME_COLORS = { y: "#ffd34d", r: "#ff5a1f" };
const BUBBLE = ["wwwww", "wwgww", "wwgww", "wwgww", "wwwww", "wwgww", "wwwww", ".w..."];
const BUBBLE_COLORS = { w: "#f1ede4", g: "#b97c0d" };
const STAMP = ["r...r", ".r.r.", "..r..", ".r.r.", "r...r"];
const STAMP_COLORS = { r: "#ff4d4d" };
const SPARK = [".w.", "www", ".w."];
const MOON = ["..mmmm..", ".mmmmmm.", "mmmmmcmm", "mmcmmmmm", "mmmmmmmm", "mmmmcmmm", ".mmmmmm.", "..mmmm.."];
const MOON_COLORS = { m: "#efe6c8", c: "#c9bd96" };

interface Coin {
  /** Seconds into the loop it rolls in. */
  at: number;
  colors: Record<string, string>;
  rug?: boolean;
  /** Which bot alerts on it (its bubble's x). */
  by?: number;
  /** How it moons. */
  moon?: "rocket" | "bounce" | "spin" | "grow";
}

/** Where the bots stand (x of each 30-wide bot). */
const GUARD_A = 38;
const GUARD_B = 57;
const SNIPER = 84;
const NET = 106;

const COINS: Coin[] = [
  { at: 0, colors: MURK, rug: true },
  { at: 2.5, colors: GOLD, by: SNIPER, moon: "rocket" },
  { at: 5, colors: TEAL, by: NET, moon: "bounce" },
  { at: 7, colors: MURK, rug: true },
  { at: 9.5, colors: PINK, by: SNIPER, moon: "spin" },
  { at: 12.5, colors: VIOLET, by: NET, moon: "grow" },
];

const STARS: [number, number, number][] = [
  [8, 6, 0],
  [24, 18, 1.1],
  [46, 5, 0.4],
  [68, 22, 2.2],
  [90, 9, 1.6],
  [112, 17, 0.8],
  [128, 4, 2.8],
  [154, 26, 1.9],
  [36, 30, 3.1],
  [100, 31, 0.2],
];

export function TrenchScene() {
  const phone = useMediaQuery("(max-width: 560px)");
  const top = phone ? PHONE_SKY : 0;
  return (
    <figure className="ts-scene">
      <svg
        viewBox={`0 ${top} ${SCENE_W} ${SCENE_H - top}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label="Guard bots drop rug coins through a trapdoor, the model bots alert on the rest, and the alerted coins fly to the moon."
      >
        <rect width={SCENE_W} height={SCENE_H} fill="#0e0d12" />
        {STARS.map(([x, y, d]) => (
          <rect
            key={`${x}-${y}`}
            className="ts-star"
            x={x}
            y={y + top / 2}
            width={1}
            height={1}
            fill="#f1ede4"
            style={{ animationDelay: `${d}s` }}
          />
        ))}
        <g className="ts-moon">
          <Art rows={MOON} colors={MOON_COLORS} x={142} y={top + 4} />
        </g>

        {/* The bots, standing on the belt. */}
        <PixelBot
          kind="filter"
          name="Rug Filter"
          box={{ x: GUARD_A, y: FLOOR - 18, width: 20, height: 18 }}
        />
        <PixelBot kind="safe" name="Safe Play" box={{ x: GUARD_B, y: FLOOR - 18, width: 20, height: 18 }} />
        <PixelBot
          kind="sniper"
          name="Sharpshooter"
          box={{ x: SNIPER, y: FLOOR - 18, width: 20, height: 18 }}
        />
        <PixelBot kind="net" name="Wide Net" box={{ x: NET, y: FLOOR - 18, width: 20, height: 18 }} />
        {/* The launch pad. */}
        <rect x={133} y={FLOOR - 1} width={16} height={1} fill="#f2b233" />
        <rect x={135} y={FLOOR - 2} width={12} height={1} fill="#6b4a05" />

        {COINS.map((c, i) => (
          <CoinPath key={i} coin={c} />
        ))}

        {/* The belt, over the coins so a rug falls behind it. */}
        <rect y={FLOOR} width={SCENE_W} height={SCENE_H - FLOOR} fill="#17161b" />
        <rect y={FLOOR} width={SCENE_W} height={1} fill="#3b3a42" />
        <g className="ts-belt">
          {Array.from({ length: SCENE_W / 8 + 2 }, (_, i) => (
            <rect key={i} x={i * 8 - 8} y={FLOOR + 4} width={4} height={1} fill="#2c2b32" />
          ))}
        </g>
        {/* The pit and its trapdoor, in front of the guards. */}
        <rect x={26} y={FLOOR} width={8} height={8} fill="#050507" />
        <rect className="ts-door" x={26} y={FLOOR} width={8} height={1} fill="#ff4d4d" />
        <rect x={25} y={FLOOR} width={1} height={2} fill="#f2b233" />
        <rect x={34} y={FLOOR} width={1} height={2} fill="#f2b233" />
      </svg>
      <figcaption className="ts-captions">
        <span>Guards drop the rugs</span>
        <span>Bots alert</span>
        <span>Winners moon</span>
      </figcaption>
    </figure>
  );
}

function CoinPath({ coin }: { coin: Coin }) {
  const delay = { animationDelay: `${coin.at}s` } as CSSProperties;
  const kind = coin.rug ? "rug" : coin.moon!;
  return (
    <>
      <g className={`ts-coin ts-path-${kind}`} style={delay}>
        <g className={`ts-inner ts-inner-${kind}`} style={delay}>
          <Art rows={coin.rug ? RUG : COIN} colors={coin.colors} x={0} y={FLOOR - 8} />
          {coin.moon === "rocket" && (
            <g className="ts-flame" style={delay}>
              <Art rows={FLAME} colors={FLAME_COLORS} x={2} y={FLOOR} />
            </g>
          )}
          {coin.moon === "grow" &&
            [
              [-4, FLOOR - 11],
              [9, FLOOR - 9],
              [3, FLOOR - 14],
            ].map(([x, y]) => (
              <g key={`${x}`} className="ts-spark" style={delay}>
                <Art rows={SPARK} colors={{ w: "#fff6d8" }} x={x} y={y} />
              </g>
            ))}
        </g>
      </g>
      {coin.rug ? (
        <g className="ts-stamp" style={delay}>
          <Art rows={STAMP} colors={STAMP_COLORS} x={GUARD_A + 8} y={FLOOR - 25} />
        </g>
      ) : (
        <g className="ts-bubble" style={delay}>
          <Art rows={BUBBLE} colors={BUBBLE_COLORS} x={(coin.by ?? SNIPER) + 14} y={FLOOR - 27} />
        </g>
      )}
    </>
  );
}
