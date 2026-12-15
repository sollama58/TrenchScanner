/**
 * The README's graphics (user ask 2026-12-15, "more stylized with more graphics/usage of model
 * sprites", for the hackathon review): the banner, the model roster, the pipeline strip and one
 * badge per style, drawn from the site's own pixel bots (apps/web/src/components/botSprites.ts)
 * in the colours and motions the site gives them (modelColor.ts, models.css), so the README's
 * bots are the app's bots rather than copies that drift.
 *
 * Writes animated SVGs to docs/images/art/. GitHub serves an SVG in an <img> as a picture: no
 * scripts and no outside fonts, so the pixel font (Silkscreen, already a web dependency) is
 * embedded and the motions are plain CSS inside each file.
 *
 *   npx tsx scripts/readme-art/build.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { botLayers, GRID_H, GRID_W } from "../../apps/web/src/components/botSprites.js";
import { modelHue } from "../../apps/web/src/modelColor.js";
import { STYLES, type StyleKind } from "../../apps/web/src/modelStyle.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const out = join(root, "docs", "images", "art");
const require = createRequire(join(root, "apps", "web", "package.json"));

const ORANGE = "#ff7a2f";
const GOLD = "#f0b232";
const INK = "#0b0c10";
const PANEL = "#14161d";
const LINE = "#2a2d38";
const TEXT = "#e9edf5";
const MUTED = "#9aa1b2";
const GREEN = "#3ddc84";
const SANS = "'Segoe UI', Helvetica, Arial, sans-serif";

function fontFace(weight: 400 | 700): string {
  const file = require.resolve(`@fontsource/silkscreen/files/silkscreen-latin-${weight}-normal.woff2`);
  const b64 = readFileSync(file).toString("base64");
  return `@font-face{font-family:'Silk';font-weight:${weight};src:url(data:font/woff2;base64,${b64}) format('woff2');}`;
}

/** The bots' motions, exactly as the site has them: models.css from `.pbot g` to its reduced-motion rule. */
function botCss(): string {
  const css = readFileSync(join(root, "apps", "web", "src", "models.css"), "utf8");
  const start = css.indexOf(".pbot g {");
  const reduced = css.indexOf("@media (prefers-reduced-motion: reduce)", start);
  const end = css.indexOf("}\n}", reduced) + 3;
  if (start < 0 || reduced < 0 || end < 3) throw new Error("models.css: the pixel bot rules moved");
  return css.slice(start, end);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** One bot as a nested SVG at (x, y), `size` wide. */
function bot(kind: StyleKind, name: string, x: number, y: number, size: number, extraClass = ""): string {
  const h = (size * GRID_H) / GRID_W;
  const layers = botLayers(kind, modelHue(name))
    .map((l) => {
      const cls = l.motion
        ? ` class="${l.motion
            .split(" ")
            .map((m) => `pb-${m}`)
            .join(" ")}"`
        : "";
      return `<g${cls}>${l.paints.map((p) => `<path fill="${p.fill}" d="${p.d}"/>`).join("")}</g>`;
    })
    .join("");
  return `<svg class="pbot ${extraClass}" x="${x}" y="${y}" width="${size}" height="${h}" viewBox="0 0 ${GRID_W} ${GRID_H}" shape-rendering="crispEdges" overflow="visible">${layers}</svg>`;
}

function svg(w: number, h: number, title: string, body: string, extraCss = "", bold = true): string {
  const fonts = fontFace(400) + (bold ? fontFace(700) : "");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}">
<title>${esc(title)}</title>
<style>${fonts}
.pbot{overflow:visible}
${botCss()}
.px{font-family:'Silk',monospace}
.sans{font-family:${SANS}}
${extraCss}
</style>
${body}
</svg>
`;
}

/** The arcade grid the site's home page sits on. */
function gridBg(w: number, h: number, id: string): string {
  return `<defs><pattern id="${id}" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="#1b1d25" stroke-width="1"/></pattern>
<radialGradient id="${id}-glow" cx="50%" cy="0%" r="80%"><stop offset="0" stop-color="${ORANGE}" stop-opacity="0.16"/><stop offset="1" stop-color="${ORANGE}" stop-opacity="0"/></radialGradient></defs>
<rect width="${w}" height="${h}" rx="18" fill="${INK}"/><rect width="${w}" height="${h}" rx="18" fill="url(#${id})"/><rect width="${w}" height="${h}" rx="18" fill="url(#${id}-glow)"/>`;
}

const style = (kind: StyleKind) => {
  const s = STYLES.find((x) => x.kind === kind);
  if (!s) throw new Error(`no style ${kind}`);
  return s;
};

function banner(): string {
  const w = 1200;
  const h = 400;
  const order: StyleKind[] = [
    "net",
    "sniper",
    "hunter",
    "rocket",
    "pattern",
    "crowd",
    "team",
    "filter",
    "rules",
    "hype",
    "formula",
    "safe",
  ];
  const size = 78;
  const gap = (w - 80 - order.length * size) / (order.length - 1);
  const bots = order
    .map((k, i) => {
      const x = 40 + i * (size + gap);
      return `<g class="bob" style="animation-delay:${(i % 4) * 0.25}s">${bot(k, style(k).name, x, 270, size)}</g>`;
    })
    .join("");
  const coins = [150, 420, 690, 960]
    .map(
      (x, i) =>
        `<g class="coin" style="animation-delay:${i * 0.6}s"><circle cx="${x}" cy="246" r="9" fill="${GOLD}" stroke="#7a5310" stroke-width="2"/><text x="${x}" y="250" text-anchor="middle" class="px" font-size="10" fill="#7a5310">$</text></g>`,
    )
    .join("");
  return svg(
    w,
    h,
    "TrenchScanner: bots that read the trenches",
    `${gridBg(w, h, "g")}
<clipPath id="top"><rect width="${w}" height="${h}" rx="18"/></clipPath><rect x="0" y="0" width="${w}" height="8" fill="${GOLD}" clip-path="url(#top)"/>
<text x="600" y="118" text-anchor="middle" class="px" font-weight="700" font-size="64" letter-spacing="6" fill="${TEXT}">TRENCHSCANNER</text>
<text x="600" y="168" text-anchor="middle" class="px" font-size="24" letter-spacing="3" fill="${GOLD}">BOTS THAT READ THE TRENCHES</text>
<text x="600" y="210" text-anchor="middle" class="sans" font-size="20" fill="${MUTED}">Twelve styles of model scan every new Solana coin, screen out the rugs, and alert on a few.</text>
${coins}
<rect x="24" y="${270 + (size * GRID_H) / GRID_W + 6}" width="${w - 48}" height="6" rx="3" fill="${LINE}"/>
${bots}`,
    `.bob{animation:bob 1.6s steps(3) infinite}
@keyframes bob{0%,100%{transform:translateY(0)}40%{transform:translateY(-5px)}}
.coin{animation:coin 2.4s linear infinite}
@keyframes coin{0%{transform:translateY(0);opacity:0}15%{opacity:1}80%{opacity:1}100%{transform:translateY(-40px);opacity:0}}
@media (prefers-reduced-motion: reduce){.bob,.coin{animation:none}}`,
  );
}

function roster(): string {
  const cols = 4;
  const tileW = 270;
  const tileH = 196;
  const gap = 20;
  const pad = 30;
  const head = 76;
  const rows = Math.ceil(STYLES.length / cols);
  const w = pad * 2 + cols * tileW + (cols - 1) * gap;
  const h = head + pad + rows * tileH + (rows - 1) * gap;
  const tiles = STYLES.map((s, i) => {
    const x = pad + (i % cols) * (tileW + gap);
    const y = head + Math.floor(i / cols) * (tileH + gap);
    const hue = modelHue(s.name);
    const words = s.blurb.split(" ");
    const lines: string[] = [""];
    for (const word of words) {
      const cur = lines[lines.length - 1] ?? "";
      if ((cur + " " + word).trim().length > 32) lines.push(word);
      else lines[lines.length - 1] = (cur + " " + word).trim();
    }
    return `<g>
<rect x="${x}" y="${y}" width="${tileW}" height="${tileH}" rx="12" fill="${PANEL}" stroke="hsl(${hue} 45% 32%)" stroke-width="2"/>
<rect x="${x + 4}" y="${y + tileH - 10}" width="${tileW - 8}" height="6" rx="3" fill="hsl(${hue} 60% 50%)" opacity="0.35"/>
${bot(s.kind, s.name, x + tileW / 2 - 42, y + 14, 84)}
<text x="${x + tileW / 2}" y="${y + 124}" text-anchor="middle" class="px" font-weight="700" font-size="17" letter-spacing="1" fill="hsl(${hue} 90% 72%)">${esc(s.name.toUpperCase())}</text>
${lines.map((l, j) => `<text x="${x + tileW / 2}" y="${y + 150 + j * 19}" text-anchor="middle" class="sans" font-size="14.5" fill="${MUTED}">${esc(l)}</text>`).join("")}
</g>`;
  }).join("");
  return svg(
    w,
    h,
    "The twelve model styles",
    `${gridBg(w, h, "r")}
<text x="${pad}" y="50" class="px" font-weight="700" font-size="22" letter-spacing="3" fill="${GOLD}">THE ROSTER</text>
<text x="${w - pad}" y="50" text-anchor="end" class="sans" font-size="16" fill="${MUTED}">12 styles · 41 models · each graded on its own live record</text>
${tiles}`,
  );
}

function pipeline(): string {
  const w = 1200;
  const h = 290;
  const stages: { kind: StyleKind | null; title: string; sub: string; color: string }[] = [
    {
      kind: "net",
      title: "EVERY NEW COIN",
      sub: "Pump.fun launches and revivals, every minute",
      color: GOLD,
    },
    {
      kind: "filter",
      title: "RUG SCREEN",
      sub: "12 hard checks: authorities, LP, snipers, rings",
      color: "#e5534b",
    },
    {
      kind: "crowd",
      title: "41 MODELS",
      sub: "Chart, holders and story, scored and ranked",
      color: "#8b7cf6",
    },
    {
      kind: "rules",
      title: "AI JUDGE",
      sub: "Claude gives a buy or no-buy second opinion",
      color: "#d97757",
    },
    { kind: "safe", title: "ALERTED", sub: "Dashboard, Telegram, webhooks, MCP, extension", color: GREEN },
  ];
  const sw = 200;
  const gap = (w - 60 - stages.length * sw) / (stages.length - 1);
  const parts = stages
    .map((s, i) => {
      const x = 30 + i * (sw + gap);
      const arrow =
        i < stages.length - 1
          ? `<g class="flow" style="animation-delay:${i * 0.3}s"><path d="M${x + sw + 6} 120h${gap - 16}" stroke="${LINE}" stroke-width="4" stroke-dasharray="6 6"/><path d="M${x + sw + gap - 12} 112l8 8-8 8" fill="none" stroke="${ORANGE}" stroke-width="4"/></g>`
          : "";
      const name = s.kind ? style(s.kind).name : "";
      const words = s.sub.split(" ");
      const lines: string[] = [""];
      for (const word of words) {
        const cur = lines[lines.length - 1] ?? "";
        if ((cur + " " + word).trim().length > 26) lines.push(word);
        else lines[lines.length - 1] = (cur + " " + word).trim();
      }
      return `<rect x="${x}" y="40" width="${sw}" height="${h - 70}" rx="12" fill="${PANEL}" stroke="${s.color}" stroke-opacity="0.55" stroke-width="2"/>
<text x="${x + 16}" y="66" class="px" font-size="12" fill="${s.color}">STAGE ${i + 1}</text>
${s.kind ? bot(s.kind, name, x + sw / 2 - 36, 76, 72) : ""}
<text x="${x + sw / 2}" y="180" text-anchor="middle" class="px" font-weight="700" font-size="14" letter-spacing="1" fill="${TEXT}">${esc(s.title)}</text>
${lines.map((l, j) => `<text x="${x + sw / 2}" y="${204 + j * 18}" text-anchor="middle" class="sans" font-size="13.5" fill="${MUTED}">${esc(l)}</text>`).join("")}
${arrow}`;
    })
    .join("");
  return svg(
    w,
    h,
    "Every coin in, a few alerts out: discovery, rug screen, models, AI judge, alert",
    `${gridBg(w, h, "p")}
<text x="30" y="26" class="px" font-weight="700" font-size="14" letter-spacing="2" fill="${GOLD}">EVERY COIN IN, A FEW ALERTS OUT</text>
${parts}`,
    `.flow{animation:flow 1.5s steps(3) infinite}
@keyframes flow{0%,100%{opacity:.45}50%{opacity:1}}
@media (prefers-reduced-motion: reduce){.flow{animation:none}}`,
  );
}

/** One style's bot alone, for inline use beside a heading or in a table. */
function badge(kind: StyleKind): string {
  const s = style(kind);
  return svg(64, 58, s.name, bot(kind, s.name, 2, 2, 60), "", false);
}

mkdirSync(join(out, "bots"), { recursive: true });
writeFileSync(join(out, "banner.svg"), banner());
writeFileSync(join(out, "roster.svg"), roster());
writeFileSync(join(out, "pipeline.svg"), pipeline());
for (const s of STYLES) writeFileSync(join(out, "bots", `${s.kind}.svg`), badge(s.kind));
console.log(`wrote ${3 + STYLES.length} SVGs to ${out}`);
