import type { StyleKind } from "../modelStyle";

/**
 * The models' characters as arcade pixel bots (user pick 2026-12-08, "Arcade cabinet bots" of
 * three pixel-bot mockups): one robot drawn on a 20 x 18 grid in the model's own hue, carrying its
 * trading style's gear (the Sharpshooter's scope and rifle, Big Game's safari hat, Moonshot's jet
 * pack...), with a dark outline and three-tone shading worked out from the drawing. Each moving
 * part is its own layer, named by the class models.css animates (`pb-<motion>`).
 */

export const GRID_W = 20;
export const GRID_H = 18;

type Cell = readonly [x: number, y: number, key: string];

/** The bot, 16 x 16, drawn at (2, 1). h outline, H head, v visor, b/B body, c chest light, f feet, a antenna. */
const BOT = [
  "................",
  ".......a........",
  ".......h........",
  "....hhhhhhhh....",
  "...hHHHHHHHHh...",
  "...hHvvvvvvHh...",
  "...hHvvvvvvHh...",
  "...hHvvvvvvHh...",
  "...hHHHHHHHHh...",
  "....hhhhhhhh....",
  ".....bbbbbb.....",
  "....bBBBBBBb....",
  "....bBBccBBb....",
  "....bBBBBBBb....",
  ".....ff..ff.....",
  "................",
];
/** A small bot, for the voters of Crowd Vote and the teammates of Team Pick. */
const MINI = ["..a..", "hhhhh", "hvEvh", "hhhhh", ".bBb.", ".f.f."];
const EYES: readonly (readonly [number, number])[] = [
  [9, 7],
  [12, 7],
];

function stamp(x: number, y: number, rows: readonly string[]): Cell[] {
  const out: Cell[] = [];
  rows.forEach((row, r) => {
    [...row].forEach((ch, c) => {
      if (ch !== ".") out.push([x + c, y + r, ch]);
    });
  });
  return out;
}

function line(x0: number, y0: number, x1: number, y1: number, key: string): Cell[] {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  const out: Cell[] = [];
  for (let i = 0; i <= n; i++) {
    out.push([Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n), key]);
  }
  return out;
}

interface Gear {
  /** Gear that sits still, drawn and shaded with the body. */
  still?: Cell[];
  /** A class for the still gear's own motion (models.css pb-*). */
  stillMotion?: string;
  /** Moving parts, each with its class. */
  moving?: [motion: string, cells: Cell[]][];
  /** The visor shows something else (Number Cruncher's sigma) in place of eyes. */
  noEyes?: boolean;
  /** Not one bot but a group of small ones: [x, y, hue shift, motion]. */
  group?: [number, number, number, string][];
  /** Small teammates beside the bot: [x, y, hue shift]. */
  mates?: [number, number, number][];
}

const GEAR: Record<StyleKind, Gear> = {
  sniper: {
    still: [...line(1, 16, 19, 9, "g"), ...stamp(13, 4, ["sss", "s.s", "sss"])],
    stillMotion: "sway",
    moving: [["glint", [[18, 9, "W"]]]],
  },
  hunter: {
    still: stamp(5, 1, ["...kkkkkk...", "..kkkkkkkk..", "kkkkkkkkkkkk"]),
    moving: [["rise", stamp(8, 11, ["..c..", ".c.c.", "c...c"])]],
  },
  rocket: {
    still: stamp(16, 10, ["kk", "kk", "kk", "kk"]),
    stillMotion: "shake",
    moving: [["flame", stamp(16, 14, ["ff", "yy", ".f"])]],
  },
  net: {
    moving: [
      [
        "swing",
        [...line(15, 14, 16, 7, "g"), ...stamp(14, 1, [".ssss.", "s.s.ss", "ssssss", "s.s.s.", ".ssss."])],
      ],
    ],
  },
  pattern: {
    moving: [["scan", stamp(1, 9, [".sss.", "s...s", "s...s", "s...s", ".sss.", "....gg", ".....gg"])]],
  },
  crowd: {
    group: [
      [1, 8, 0, "hop"],
      [7, 4, 25, "hop late"],
      [13, 8, -25, "hop later"],
    ],
  },
  team: {
    mates: [
      [0, 9, -30],
      [15, 9, 30],
    ],
  },
  filter: {
    still: stamp(6, 10, ["kkkkkkkk", "k.k.k.kk", "kkkkkkkk", "kk.k.k.k", "kkkkkkkk", ".kkkkkk.", "..kkkk.."]),
    stillMotion: "pulse",
  },
  rules: {
    still: stamp(14, 9, [".gg.", "wwwww", "wwwww", "wwwww", "wwwww", "wwwww", "wwwww"]),
    moving: [
      [
        "tick",
        [
          [15, 11, "C"],
          [16, 12, "C"],
          [17, 11, "C"],
          [15, 14, "C"],
          [16, 15, "C"],
          [17, 14, "C"],
        ],
      ],
    ],
  },
  hype: {
    still: stamp(15, 6, ["..k", "kkk", "kkk", "..k"]),
    moving: [
      [
        "wave",
        [
          [19, 5, "s"],
          [19, 7, "s"],
          [19, 9, "s"],
          [18, 4, "s"],
          [18, 10, "s"],
        ],
      ],
    ],
  },
  formula: {
    noEyes: true,
    moving: [["flip", stamp(8, 5, ["cccc", ".c..", "..c.", ".c..", "cccc"])]],
  },
  safe: {
    still: [
      ...stamp(4, 0, ["...kkkkkkkk...", "..kkkkkkkkkk..", ".kkkkkkkkkkkk."]),
      ...stamp(15, 9, ["kkkk", "kCCk", "kCCk", ".kk."]),
    ],
  },
};

/** The bot's colours from the model's hue: arcade tones, LED eyes in the hue itself. */
export function palette(h: number): Record<string, string> {
  return {
    a: `hsl(${h} 95% 70%)`,
    h: `hsl(${h} 45% 42%)`,
    H: `hsl(${h} 60% 55%)`,
    v: "#05060a",
    b: `hsl(${h} 45% 40%)`,
    B: `hsl(${h} 50% 52%)`,
    c: `hsl(${h} 95% 72%)`,
    k: `hsl(${h} 70% 70%)`,
    E: `hsl(${h} 100% 75%)`,
    f: "#ff7a2f",
    y: "#ffd36b",
    g: "#6b7280",
    s: "#e9edf5",
    w: "#e9edf5",
    W: "#ffffff",
    C: "#16a34a",
    o: "#05060a",
    hi: "rgba(255,255,255,0.28)",
    lo: "rgba(0,0,0,0.35)",
  };
}

const key = (x: number, y: number) => y * 64 + x;

/** The cells just outside a drawing (4-neighbours), for its dark pixel outline. */
export function outlineOf(cells: readonly Cell[]): Cell[] {
  const filled = new Set(cells.map(([x, y]) => key(x, y)));
  const seen = new Set<number>();
  const out: Cell[] = [];
  for (const [x, y] of cells) {
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const k = key(x + dx, y + dy);
      if (!filled.has(k) && !seen.has(k)) {
        seen.add(k);
        out.push([x + dx, y + dy, "o"]);
      }
    }
  }
  return out;
}

/** Light on a cell's top or left edge, shadow on its bottom or right: three tones from two. */
export function shadingOf(cells: readonly Cell[]): Cell[] {
  const filled = new Set(cells.map(([x, y]) => key(x, y)));
  const flat = new Set(["v", "E", "W", "s", "w", "C", "f", "y"]);
  const out: Cell[] = [];
  for (const [x, y, k] of cells) {
    if (flat.has(k)) continue;
    if (!filled.has(key(x, y - 1)) || !filled.has(key(x - 1, y))) out.push([x, y, "hi"]);
    else if (!filled.has(key(x, y + 1)) || !filled.has(key(x + 1, y))) out.push([x, y, "lo"]);
  }
  return out;
}

/** One fill: every pixel of that colour in a layer, as a single path. */
export interface Paint {
  fill: string;
  d: string;
}
/** A layer and the class models.css moves it with ("" for none). */
export interface BotLayer {
  motion: string;
  paints: Paint[];
}

function paintsOf(cells: readonly Cell[], colors: Record<string, string>): Paint[] {
  const by = new Map<string, string[]>();
  for (const [x, y, k] of cells) {
    const fill = colors[k] ?? k;
    const list = by.get(fill) ?? [];
    list.push(`M${x} ${y}h1v1h-1z`);
    by.set(fill, list);
  }
  return [...by].map(([fill, parts]) => ({ fill, d: parts.join("") }));
}

function miniLayers(x: number, y: number, hue: number, motion: string): BotLayer[] {
  const cells = stamp(x, y, MINI);
  const p = palette(hue);
  return [{ motion, paints: paintsOf([...outlineOf(cells), ...cells, ...shadingOf(cells)], p) }];
}

function body(kind: StyleKind, hue: number): BotLayer[] {
  const g = GEAR[kind];
  const p = palette(hue);
  if (g.group) return g.group.flatMap(([x, y, dh, motion]) => miniLayers(x, y, hue + dh, motion));
  const bot = stamp(2, 1, BOT);
  const still = g.still ?? [];
  const moving = g.moving ?? [];
  const everything = [...bot, ...still, ...moving.flatMap(([, c]) => c)];
  const layers: BotLayer[] = [];
  for (const [x, y, dh] of g.mates ?? []) layers.push(...miniLayers(x, y, hue + dh, "mate"));
  layers.push({ motion: "", paints: paintsOf([...outlineOf(everything), ...bot, ...shadingOf(bot)], p) });
  if (!g.noEyes)
    layers.push({
      motion: "blink",
      paints: paintsOf(
        EYES.map(([x, y]) => [x, y, "E"] as Cell),
        p,
      ),
    });
  layers.push({ motion: "antenna", paints: paintsOf([[9, 2, "a"]], p) });
  if (still.length > 0) {
    layers.push({ motion: g.stillMotion ?? "", paints: paintsOf([...still, ...shadingOf(still)], p) });
  }
  for (const [motion, cells] of moving) layers.push({ motion, paints: paintsOf(cells, p) });
  return layers;
}

const cache = new Map<string, BotLayer[]>();

/** A style's bot in a hue, as layers of single-colour paths (drawn once per style and hue). */
export function botLayers(kind: StyleKind, hue: number): BotLayer[] {
  const id = `${kind}:${hue}`;
  let layers = cache.get(id);
  if (!layers) {
    layers = body(kind, hue);
    cache.set(id, layers);
  }
  return layers;
}
