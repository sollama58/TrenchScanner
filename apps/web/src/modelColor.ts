/**
 * Each model's own colour (Ember redesign, user ask 2026-12-08: models "better stylized and
 * labeled"), picked from its name so a model keeps its colour on every card, in the feed's model
 * strip and across reloads. A hue from the name, skipping the ember orange of the brand, the win
 * green and the loss red a card already uses, at one lightness that reads on the black page.
 */

/** The hues a model may take: gold to lime, then teal round through blue, violet and pink. */
const HUE_BANDS: readonly (readonly [number, number])[] = [
  [44, 88],
  [165, 340],
];
const HUE_SPAN = HUE_BANDS.reduce((n, [a, b]) => n + (b - a), 0);

/**
 * The models people see most, set apart by hand: a hash alone put three of them in the same blue.
 * Keyed by lower-case name (packages/core/src/curation/contestants.ts).
 */
const NAMED_HUES: Readonly<Record<string, number>> = {
  trader: 48,
  moonshot: 270,
  sharp: 200,
  momentum: 80,
  "order flow": 325,
  safe: 172,
  consensus: 238,
  agreement: 255,
  "sharp agreement": 215,
  "top slice": 300,
  trees: 185,
  gems: 290,
  winners: 60,
};

/** A steady hash of the name (FNV-1a, then mixed), so the colour never depends on load order. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** The model's hue in degrees, from its name (case and spacing ignored). */
export function modelHue(name: string): number {
  const key = name.trim().toLowerCase();
  const named = NAMED_HUES[key];
  if (named !== undefined) return named;
  let at = hash(key) % HUE_SPAN;
  for (const [a, b] of HUE_BANDS) {
    if (at < b - a) return a + at;
    at -= b - a;
  }
  return HUE_BANDS[0]![0];
}

/** The model's colour, from its name; the muted ink without one. */
export function modelColor(name: string | null | undefined): string {
  if (!name?.trim()) return "var(--muted)";
  return `hsl(${modelHue(name)} 85% 68%)`;
}
