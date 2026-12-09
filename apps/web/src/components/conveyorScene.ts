/**
 * The home page's conveyor scene (owner's picks, 2026-12-09): coins drop from a chute onto a belt,
 * a scanner lights each one red or green, the shield bot beside it knocks the rugs into a bin
 * (more than half of them), and five picker models along the catwalk each call a coin, which
 * launches straight up. A pick either stalls halfway (cracks and falls, pops, or floats down on a
 * chute) or goes all the way: a green 2x to 8x flash, a firework, or a rocket to the moon at 10x.
 *
 * Pixel art on a 1-unit grid. Everything runs on one loop of LOOP seconds: each coin's parts share
 * the coin's negative animation delay, so the loop wraps without a seam and a fresh page opens
 * mid-scene. The keyframes are generated here, once, from waypoints; motion moves in steps() of
 * one unit, so the art stays on its grid. All markup comes from the constants in this file.
 */

export const SCENE_W = 200;
export const SCENE_H = 90;
export const LOOP = 32;
/** The belt's top. */
export const BELT = 82;
/** A coin's y riding the belt. */
const ON_BELT = BELT - 8;
/** The catwalk: where the bots' feet stand. */
export const WALK = 70;
/** Belt speed, units per second. */
const SPEED = 30;
/** How high a stalled pick gets: about half the sky. */
const HALF = 38;
const CHUTE_X = 5;
/** Where the shield's hammer meets a rug. */
const HIT_X = 44;
/** A coin drops from the chute every GAP seconds. */
const GAP = 0.8;

/** The shield stands by the scanner; the five pickers along the catwalk (x of each 20-wide bot). */
export const SHIELD_X = 37;
export const PICKER_X = [78, 102, 126, 150, 174] as const;

/** R: a rug the shield knocks off; G: a coin a picker calls. 22 rugs, 18 picks. */
export const PATTERN = "RGRRGRGRRGRGRRGRGRGRRGRRGRGRRGRGRRGRGRGR";

/**
 * What each pick does, in order: H1 cracks and falls, H2 pops, H3 floats down on a chute (all
 * stall halfway); W<n> climbs and flashes n x in green; F<n> bursts like a firework at n x;
 * M flies to the moon (10x).
 */
export const OUTCOMES = [
  "W2",
  "H1",
  "W4",
  "M",
  "W3",
  "H2",
  "F6",
  "W2",
  "W5",
  "H3",
  "M",
  "W4",
  "H1",
  "W8",
  "F5",
  "W3",
  "H2",
  "M",
] as const;

type Step = number | "ease" | "out";
interface Wp {
  t: number;
  x: number;
  y: number;
  op?: number;
  s?: number;
  /** How the coin moves into this point: steps (default one per unit), or an ease. */
  step?: Step;
}

const COIN = ["..oooo..", ".obbbbo.", "obwbbbso", "obbbbbso", "obbbbbso", "obbbbsso", ".osssso.", "..oooo.."];
const RUG = ["..oooo..", ".obbobo.", "obwbobso", "obbobbso", "obobbbso", "obbobsso", ".osssso.", "..oooo.."];
const CRACK = [
  "........",
  "...k....",
  "...kk...",
  "....k...",
  "...kk...",
  "..k.....",
  "........",
  "........",
];
type CoinColors = { o: string; b: string; s: string; w: string };
const coinColors = (b: string, s: string): CoinColors => ({ o: "#120f08", b, s, w: "#fff6d8" });
const GOOD = [
  coinColors("#f2b233", "#b97c0d"),
  coinColors("#3fd6c2", "#1d8f84"),
  coinColors("#f472b6", "#b0407e"),
  coinColors("#a78bfa", "#6d4fd0"),
];
const MURK = coinColors("#7d8a4a", "#4c5629");
const GREY = coinColors("#6b6a72", "#45444b");
const FLAME = [".yy.", "yrry", ".rr.", "..r."];
const FLAME_COLORS = { y: "#ffd34d", r: "#ff5a1f" };
const TRAIL = [".yy.", ".yy.", "..y.", ".y.."];
const SMOKE = [".ss.", "ssss", ".ss."];
const BUBBLE = ["wwwww", "wwgww", "wwgww", "wwgww", "wwwww", "wwgww", "wwwww", ".w..."];
const BUBBLE_COLORS = { w: "#f1ede4", g: "#b97c0d" };
const CROSS = ["r...r", ".r.r.", "..r..", ".r.r.", "r...r"];
const RED = { r: "#ff4d4d" };
const STAR = ["..w..", "..w..", "wwwww", "..w..", "..w.."];
const MOON = ["..mmmm..", ".mmmmmm.", "mmmmmcmm", "mmcmmmmm", "mmmmmmmm", "mmmmcmmm", ".mmmmmm.", "..mmmm.."];
const PARACHUTE = ["..cccc..", ".cccccc.", "cc.cc.cc", "c......c", ".c....c.", "..c..c..", "...cc..."];
const HAMMER = ["hhh", "hhh", ".t.", ".t.", ".t.", ".t."];
const GLYPH_X = ["g.g", "g.g", ".g.", "g.g", "g.g"];
const GLYPHS: Record<string, readonly string[]> = {
  "0": ["ggg", "g.g", "g.g", "g.g", "ggg"],
  "1": [".g.", "gg.", ".g.", ".g.", "ggg"],
  "2": ["ggg", "..g", "ggg", "g..", "ggg"],
  "3": ["ggg", "..g", ".gg", "..g", "ggg"],
  "4": ["g.g", "g.g", "ggg", "..g", "..g"],
  "5": ["ggg", "g..", "ggg", "..g", "ggg"],
  "6": ["ggg", "g..", "ggg", "g.g", "ggg"],
  "7": ["ggg", "..g", ".g.", ".g.", ".g."],
  "8": ["ggg", "g.g", "ggg", "g.g", "ggg"],
  "9": ["ggg", "g.g", "ggg", "..g", "ggg"],
};
const GREEN = "#4ade80";

/** Pixel rows to one path per colour ('.' is empty), drawn from (x, y). */
export function pixels(rows: readonly string[], colors: Record<string, string>, x = 0, y = 0): string {
  const byColor = new Map<string, string>();
  rows.forEach((row, r) => {
    [...row].forEach((ch, c) => {
      const fill = colors[ch];
      if (fill) byColor.set(fill, `${byColor.get(fill) ?? ""}M${x + c} ${y + r}h1v1h-1z`);
    });
  });
  return [...byColor].map(([fill, d]) => `<path fill="${fill}" d="${d}"/>`).join("");
}

/** "10X" as 3x5 glyph rows, one blank column between letters. */
export function label(text: string): string[] {
  const rows = ["", "", "", "", ""];
  [...text].forEach((ch, i) => {
    const glyph = GLYPHS[ch] ?? GLYPH_X;
    rows.forEach((_, r) => (rows[r] += (i ? "." : "") + (glyph[r] ?? "")));
  });
  return rows;
}

const rect = (x: number, y: number, w: number, h: number, fill: string, extra = "") =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"${extra}/>`;

/** Belt travel time from the chute to x. */
const beltTime = (x: number) => (x - CHUTE_X) / SPEED;

class Sheet {
  rules: string[] = [];
  private n = 0;

  private pct(t: number) {
    return `${Math.max(0, Math.min(100, (t / LOOP) * 100)).toFixed(3)}%`;
  }

  private add(prefix: string, frames: string[], delay: number, extra = "") {
    const name = `ts-${prefix}${++this.n}`;
    const d = delay ? `;animation-delay:${(delay - LOOP).toFixed(2)}s` : "";
    this.rules.push(
      `@keyframes ${name}{${frames.join("")}}.${name}{animation:${name} ${LOOP}s infinite both${d};${extra}}`,
    );
    return name;
  }

  /** A path through waypoints (seconds from `delay`), hidden before the first and after the last. */
  track(wps: Wp[], delay = 0) {
    const tf = (w: Wp) => `translate(${w.x}px,${w.y}px)${w.s ? ` scale(${w.s})` : ""}`;
    const f: string[] = [];
    const first = wps[0];
    const last = wps[wps.length - 1];
    if (!first || !last) throw new Error("A track needs a waypoint");
    if (first.t > 0) {
      f.push(`0%{opacity:0;transform:${tf(first)};animation-timing-function:steps(1)}`);
      f.push(
        `${this.pct(first.t - 0.01)}{opacity:0;transform:${tf(first)};animation-timing-function:steps(1)}`,
      );
    }
    wps.forEach((w, i) => {
      const next = wps[i + 1];
      let timing = "";
      if (next) {
        const st = next.step;
        if (st === "ease") timing = "animation-timing-function:cubic-bezier(.55,0,1,.45)";
        else if (st === "out") timing = "animation-timing-function:cubic-bezier(0,.55,.45,1)";
        else {
          const n = st ?? Math.max(1, Math.round(Math.hypot(next.x - w.x, next.y - w.y)));
          timing = `animation-timing-function:steps(${n})`;
        }
      }
      f.push(`${this.pct(w.t)}{opacity:${w.op ?? 1};transform:${tf(w)};${timing}}`);
    });
    f.push(`${this.pct(last.t + 0.01)},100%{opacity:0;transform:${tf(last)}}`);
    return this.add("k", f, delay, "opacity:0");
  }

  /** Shown (with a small pop) inside each window, hidden otherwise. */
  blink(windows: [number, number][], delay = 0, origin = "center") {
    const f = ["0%{opacity:0}"];
    for (const [a, b] of windows) {
      f.push(`${this.pct(a - 0.01)}{opacity:0;transform:scale(.4)}`);
      f.push(`${this.pct(a)}{opacity:1;transform:scale(.7);animation-timing-function:steps(1)}`);
      f.push(`${this.pct(a + 0.1)}{opacity:1;transform:none}`);
      f.push(`${this.pct(b)}{opacity:1;transform:none}`);
      f.push(`${this.pct(b + 0.01)}{opacity:0}`);
    }
    f.push("100%{opacity:0}");
    return this.add("b", f, delay, `opacity:0;transform-origin:${origin}`);
  }

  /** A bot's hop at each time (seconds into the loop). */
  hop(times: number[], dy = -3, dur = 0.3) {
    const f = ["0%{transform:none}"];
    for (const t of [...times].sort((a, b) => a - b)) {
      f.push(`${this.pct(t)}{transform:none;animation-timing-function:steps(1)}`);
      f.push(`${this.pct(t + 0.02)}{transform:translateY(${dy}px);animation-timing-function:steps(1)}`);
      f.push(`${this.pct(t + dur)}{transform:none}`);
    }
    f.push("100%{transform:none}");
    return this.add("h", f, 0);
  }

  /** The hammer: raised, then down on each time. */
  swing(times: number[], up: number, down: number, dur = 0.25) {
    const f = [`0%{transform:rotate(${up}deg)}`];
    for (const t of [...times].sort((a, b) => a - b)) {
      f.push(`${this.pct(t - dur)}{transform:rotate(${up}deg);animation-timing-function:steps(2)}`);
      f.push(`${this.pct(t)}{transform:rotate(${down}deg);animation-timing-function:steps(2)}`);
      f.push(`${this.pct(t + dur)}{transform:rotate(${up}deg)}`);
    }
    f.push(`100%{transform:rotate(${up}deg)}`);
    return this.add("s", f, 0);
  }
}

const g = (cls: string, inner: string, extra = "") => `<g class="${cls}"${extra}>${inner}</g>`;

/** The i-th item, going round the list. */
const cycle = <T>(list: readonly T[], i: number): T => list[i % list.length] as T;

/** A loop time (any number of seconds) folded into the loop. */
const fold = (t: number) => ((t % LOOP) + LOOP) % LOOP;

interface Ending {
  path: Wp[];
  /** Parts riding with the coin (drawn over it). */
  riders: string;
  /** Parts drawn on their own. */
  parts: string;
}

/** A pick's flight from (x, y) at t: the waypoints after launch and the parts around it. */
function ending(
  s: Sheet,
  kind: string,
  x: number,
  y: number,
  t: number,
  colors: CoinColors,
  delay: number,
): Ending {
  const lab = (text: string, lx: number, ly: number, from: number, to: number) =>
    g(s.blink([[from, to]], delay), pixels(label(`${text}X`), { g: GREEN }, lx, ly));
  const side = (w: number) => (x > SCENE_W / 2 ? x - w - 3 : x + 11);
  if (kind === "H1") {
    // Sputters at half height, cracks, and falls back behind the belt.
    const grey = s.blink([[t + 1.3, t + 2.2]], delay);
    return {
      path: [
        { t: t + 0.9, x, y: HALF, step: "out" },
        { t: t + 1.05, x: x - 1, y: HALF, step: 1 },
        { t: t + 1.2, x: x + 1, y: HALF + 1, step: 1 },
        { t: t + 1.35, x, y: HALF, step: 1 },
        { t: t + 1.5, x: x + 1, y: HALF + 1, step: 1 },
        { t: t + 2.2, x: x + 2, y: BELT + 4, step: "ease" },
      ],
      riders: g(grey, pixels(COIN, GREY)) + g(grey, pixels(CRACK, { k: "#120f08" })),
      parts: g(s.blink([[t + 1.3, t + 2.6]], delay), pixels(CROSS, RED, x + 1, HALF - 8)),
    };
  }
  if (kind === "H2") {
    // Rises halfway, swells, and pops into shards.
    let parts = "";
    const shards: [number, number][] = [
      [-8, -6],
      [8, -6],
      [-7, 6],
      [7, 6],
      [0, -9],
      [0, 9],
    ];
    for (const [dx, dy] of shards) {
      const k = s.track(
        [
          { t: t + 1.6, x: x + 3, y: HALF + 3 },
          { t: t + 2.1, x: x + 3 + dx, y: HALF + 3 + dy, step: "out" },
          { t: t + 2.3, x: x + 3 + dx, y: HALF + 4 + dy, op: 0 },
        ],
        delay,
      );
      parts += g(k, rect(0, 0, 2, 2, colors.b));
    }
    parts += g(s.blink([[t + 1.6, t + 1.8]], delay), pixels(STAR, { w: "#fff6d8" }, x + 2, HALF + 2));
    return {
      path: [
        { t: t + 0.9, x, y: HALF + 2, step: "out" },
        { t: t + 1.4, x, y: HALF },
        { t: t + 1.6, x, y: HALF, s: 1.3, step: 2 },
      ],
      riders: "",
      parts,
    };
  }
  if (kind === "H3") {
    // Rises halfway, opens a little chute, and drifts back down, grey.
    const grey = s.blink([[t + 1.3, t + 3.6]], delay);
    return {
      path: [
        { t: t + 0.9, x, y: HALF, step: "out" },
        { t: t + 1.2, x, y: HALF - 1 },
        { t: t + 3.4, x: x - 10, y: ON_BELT - 2 },
        { t: t + 3.6, x: x - 10, y: ON_BELT - 2, step: 1 },
      ],
      riders:
        g(grey, pixels(COIN, GREY)) +
        g(s.blink([[t + 1.2, t + 3.6]], delay), pixels(PARACHUTE, { c: "#f1ede4" }, 0, -8)),
      parts: "",
    };
  }
  if (kind === "M") {
    // Shakes, lights up, and flies to the moon: 10x.
    const mx = SCENE_W - 14;
    let parts = "";
    for (const dt of [0.8, 1.1, 1.4]) {
      const f = (dt - 0.7) / 1.3;
      const sx = Math.round(x + (mx - x) * f * f);
      const sy = Math.round(y - (y + 14) * f * f);
      parts += g(
        s.blink([[t + dt, t + dt + 0.9]], delay),
        pixels(SMOKE, { s: "#8f897d" }, sx + 2, sy + 8),
        ' opacity=".5"',
      );
    }
    parts += g(
      s.blink(
        [
          [t + 2.0, t + 2.3],
          [t + 2.45, t + 2.7],
        ],
        delay,
      ),
      pixels(STAR, { w: "#ffd34d" }, mx - 7, 1) + pixels(STAR, { w: "#fff6d8" }, mx + 6, 9),
    );
    parts += lab("10", mx - 20, 4, t + 2.0, t + 3.4);
    return {
      path: [
        { t: t + 0.15, x: x - 1, y, step: 1 },
        { t: t + 0.3, x: x + 1, y, step: 1 },
        { t: t + 0.45, x: x - 1, y, step: 1 },
        { t: t + 0.6, x: x + 1, y, step: 1 },
        { t: t + 0.7, x, y: y - 1, step: 1 },
        { t: t + 2.0, x: mx, y: -14, step: "ease" },
      ],
      riders: g(s.blink([[t, t + 2.0]], delay), pixels(FLAME, FLAME_COLORS, 2, 8)),
      parts,
    };
  }
  const n = Number(kind.slice(1));
  if (kind.startsWith("F")) {
    // Streaks up and bursts like a firework.
    const cx = x + 3;
    const cy = 15;
    const ring = (r: number, fill: string) => {
      const d = Math.round(r * 0.7);
      const pts: [number, number][] = [
        [0, -r],
        [r, 0],
        [0, r],
        [-r, 0],
        [d, -d],
        [d, d],
        [-d, d],
        [-d, -d],
      ];
      return pts.map(([a, b]) => rect(cx + a, cy + b, 1, 1, fill)).join("");
    };
    const parts =
      g(s.blink([[t + 1.0, t + 1.25]], delay), ring(3, "#fff6d8")) +
      g(s.blink([[t + 1.25, t + 1.6]], delay), ring(7, colors.b) + ring(4, "#ffd34d")) +
      g(s.blink([[t + 1.6, t + 2.0]], delay), ring(11, colors.b) + ring(8, colors.s), ' opacity=".6"') +
      lab(String(n), x > SCENE_W / 2 ? cx - 26 : cx + 14, cy - 2, t + 1.25, t + 2.2);
    return {
      path: [
        { t: t + 1.0, x, y: 12, step: "out" },
        { t: t + 1.01, x, y: 12, op: 0, step: 1 },
      ],
      riders: g(s.blink([[t + 0.1, t + 1.0]], delay), pixels(TRAIL, FLAME_COLORS, 2, 8), ' opacity=".7"'),
      parts,
    };
  }
  // W<n>: climbs, higher for bigger wins, and flashes n x in green with sparkles.
  const top = Math.max(8, 30 - (n - 2) * 3);
  const w = (label(`${n}X`)[0] ?? "").length;
  return {
    path: [
      { t: t + 1.0 + n * 0.06, x, y: top },
      { t: t + 2.6, x, y: top, step: 1 },
    ],
    riders: "",
    parts:
      lab(String(n), side(w), top + 2, t + 1.0 + n * 0.06, t + 2.6) +
      g(
        s.blink(
          [
            [t + 1.1, t + 1.35],
            [t + 1.6, t + 1.85],
            [t + 2.1, t + 2.35],
          ],
          delay,
        ),
        pixels(STAR, { w: "#fff6d8" }, x - 6, top - 2) + pixels(STAR, { w: "#fff6d8" }, x + 5, top + 8),
      ),
  };
}

export interface Scene {
  css: string;
  /** Behind the bots: sky, catwalk, scanner. */
  back: string;
  /** Between the bots and the coins: hammer and bubbles. */
  mid: string;
  coins: string;
  /** Over the coins: bin, chute, belt. */
  front: string;
  shieldHop: string;
  pickerHops: string[];
}

let built: Scene | null = null;

export function buildScene(): Scene {
  if (built) return built;
  const s = new Sheet();
  const hits: number[] = [];
  const scanOk: number[] = [];
  const scanBad: number[] = [];
  const picks: number[][] = PICKER_X.map(() => []);
  let coins = "";
  let pick = 0;

  [...PATTERN].forEach((kind, i) => {
    const t0 = i * GAP;
    // Seconds from the coin's own start; its parts all run on its delay.
    const d = t0;
    const onBelt = 0.4;
    const path: Wp[] = [
      { t: 0, x: CHUTE_X, y: 40 },
      { t: onBelt, x: CHUTE_X, y: ON_BELT, step: "ease" },
    ];
    const scanAt = onBelt + beltTime(29);
    if (kind === "R") {
      scanBad.push(fold(t0 + scanAt));
      const hit = onBelt + beltTime(HIT_X);
      hits.push(fold(t0 + hit));
      path.push(
        { t: hit, x: HIT_X, y: ON_BELT },
        { t: hit + 0.3, x: 54, y: 46, step: "out" },
        { t: hit + 0.65, x: 64, y: 63, step: "ease" },
      );
      coins +=
        g(s.track(path, d), pixels(RUG, MURK)) +
        g(s.blink([[hit, hit + 0.5]], d), pixels(CROSS, RED, SHIELD_X + 12, 36));
      return;
    }
    const who = pick % PICKER_X.length;
    const out = cycle(OUTCOMES, pick);
    const colors = cycle(GOOD, pick);
    pick++;
    scanOk.push(fold(t0 + scanAt));
    const x = cycle(PICKER_X, who) + 6;
    const at = onBelt + beltTime(x);
    cycle(picks, who).push(fold(t0 + at));
    path.push({ t: at, x, y: ON_BELT }, { t: at + 0.4, x, y: ON_BELT, step: 1 });
    const e = ending(s, out, x, ON_BELT, at + 0.4, colors, d);
    coins += g(s.track([...path, ...e.path], d), pixels(COIN, colors) + e.riders) + e.parts;
  });

  const sky =
    rect(0, 0, SCENE_W, SCENE_H, "#0e0d12") +
    (
      [
        [8, 6],
        [24, 16],
        [46, 5],
        [68, 20],
        [90, 9],
        [112, 14],
        [128, 4],
        [60, 30],
        [100, 24],
        [20, 28],
        [140, 22],
        [160, 8],
        [170, 30],
      ] as const
    )
      .map(([x, y]) => rect(x, y, 1, 1, "#f1ede4"))
      .join("") +
    pixels(MOON, { m: "#efe6c8", c: "#c9bd96" }, SCENE_W - 14, 3);
  const catwalk =
    rect(36, WALK, SCENE_W - 36, 2, "#3b3a42") +
    Array.from({ length: Math.ceil((SCENE_W - 40) / 24) }, (_, i) =>
      rect(40 + i * 24, WALK + 2, 2, BELT - WALK - 2, "#24232a"),
    ).join("");
  const scanner =
    rect(20, 56, 3, BELT - 56, "#3b3a42") +
    rect(35, 56, 3, BELT - 56, "#3b3a42") +
    rect(20, 53, 18, 4, "#3b3a42") +
    rect(26, 54, 6, 2, "#24232a") +
    g(
      s.blink(scanOk.map((t) => [t, t + 0.35])),
      rect(26, 54, 6, 2, GREEN) + rect(23, 57, 12, BELT - 57, GREEN, ' opacity=".18"'),
    ) +
    g(
      s.blink(scanBad.map((t) => [t, t + 0.35])),
      rect(26, 54, 6, 2, "#ff4d4d") + rect(23, 57, 12, BELT - 57, "#ff4d4d", ' opacity=".18"'),
    );

  const hammer = g(
    s.swing(
      hits.map((t) => t - 0.05),
      -70,
      25,
    ),
    pixels(HAMMER, { h: "#9ca3af", t: "#7c5a2b" }, 52, 60),
    ' style="transform-origin:53px 66px;transform-box:view-box"',
  );
  const bubbles = PICKER_X.map((px, i) =>
    g(
      s.blink(
        cycle(picks, i).map((t) => [t, t + 0.7]),
        0,
        "bottom left",
      ),
      pixels(BUBBLE, BUBBLE_COLORS, px + 15, WALK - 27),
    ),
  ).join("");

  const bin =
    rect(60, 61, 13, 9, "#24232a") + rect(59, 60, 15, 2, "#3b3a42") + pixels(["r.r.r"], RED, 64, 65);
  const chute = rect(3, 0, 12, 62, "#24232a") + rect(5, 0, 8, 60, "#141318") + rect(2, 60, 14, 3, "#3b3a42");
  s.rules.push(
    "@keyframes ts-belt{to{transform:translateX(6px)}}.ts-belt{animation:ts-belt .2s steps(6) infinite}",
  );
  const belt =
    rect(0, BELT, SCENE_W, SCENE_H - BELT, "#24232a") +
    rect(0, BELT, SCENE_W, 1, "#3b3a42") +
    g(
      "ts-belt",
      Array.from({ length: SCENE_W / 6 + 2 }, (_, i) => rect(i * 6 - 6, BELT + 2, 3, 1, "#2c2b32")).join(""),
    ) +
    rect(0, BELT + 6, SCENE_W, SCENE_H - BELT - 6, "#141318");

  const shieldHop = s.hop(hits, -2, 0.2);
  const pickerHops = picks.map((p) => s.hop(p));
  built = {
    css: s.rules.join("\n"),
    back: sky + catwalk + scanner,
    mid: hammer + bubbles,
    coins,
    front: bin + chute + belt,
    shieldHop,
    pickerHops,
  };
  return built;
}
