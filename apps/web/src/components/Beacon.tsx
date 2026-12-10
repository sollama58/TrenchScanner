import { useEffect, useState, type ReactNode } from "react";
import type { MarketLighthouse, MarketWeather } from "../api";
import { usePolling } from "../hooks";
import { lighthousePath } from "../routes";
import { pct } from "../format";
import type { StyleKind } from "../modelStyle";
import {
  clockAngle,
  clockHour,
  clockWedges,
  hourSpan,
  hourStats,
  localClock,
  localHours,
  MIN_HOUR_GRADED,
  type HourOfDayData,
  type HourRow,
} from "../hourOfDay";
import { PixelBot } from "./PixelBot";
import { ShareButton } from "./ShareImageDialog";

/**
 * The Beacon Lighthouse (user pick 2026-12-10, "A: Beacon" of four Lighthouse redesigns): the tab
 * opens on a lighthouse over a night sea whose beam sweeps the sky, the lamp burning in the
 * market's weather, with the models' pixel bots bobbing past in boats; then the page reads as
 * numbered chapters, each told by a keeper bot. Everything here is decoration over the same
 * aggregates as before: the bots are drawn for colour only and never stand for a model's numbers.
 */

/** A bot as decoration: the name only picks its hue (modelColor.ts). */
export interface Keeper {
  kind: StyleKind;
  name: string;
}

const CONDITION_WORD: Record<MarketWeather["condition"], string> = {
  hot: "hot",
  normal: "steady",
  cold: "cold",
  unknown: "unread",
};

/** The lamp's light for a weather: ember when hot, ice when cold, warm white otherwise. */
const LAMP: Record<MarketWeather["condition"], [string, string]> = {
  hot: ["#ffe2a6", "#ff7a2f"],
  normal: ["#fff3c8", "#ffd36b"],
  cold: ["#e3f1ff", "#5aa9ff"],
  unknown: ["#f1f1f1", "#a8b0c4"],
};

const STARS = Array.from({ length: 64 }, (_, i) => ({
  x: (i * 197) % 1440,
  y: (i * 89) % 300,
  r: i % 9 ? 1 : 1.8,
  o: 0.3 + (i % 4) * 0.18,
  d: 2 + (i % 5),
  dl: (i % 7) * 0.4,
}));

function wavePath(y: number, a: number) {
  let d = `M0 ${y}`;
  for (let x = 0; x <= 2880; x += 120) d += ` Q${x + 60} ${y - a} ${x + 120} ${y}`;
  return `${d} V560 H0Z`;
}
const WAVES = [
  { d: wavePath(470, 10), fill: "#13265a", s: 26 },
  { d: wavePath(500, 12), fill: "#0e1c44", s: 18 },
  { d: wavePath(530, 14), fill: "#08112a", s: 12 },
];

/** The night sea, the lighthouse and its beam, on a 1440 x 560 canvas cropped to its box. */
export function BeaconScene({
  condition,
  narrow,
}: {
  condition: MarketWeather["condition"];
  narrow: boolean;
}) {
  const [core, glow] = LAMP[condition];
  return (
    <svg
      className="bcn-scene"
      viewBox={narrow ? "700 40 740 520" : "0 0 1440 560"}
      preserveAspectRatio="xMidYMax slice"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="bcn-sky" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#03060e" />
          <stop offset=".6" stopColor="#0c1730" />
          <stop offset="1" stopColor="#1d2b52" />
        </linearGradient>
        <linearGradient id="bcn-beam" x1="1" x2="0">
          <stop offset="0" stopColor={glow} stopOpacity=".75" />
          <stop offset="1" stopColor={glow} stopOpacity="0" />
        </linearGradient>
        <radialGradient id="bcn-glow">
          <stop offset="0" stopColor={core} />
          <stop offset=".35" stopColor={glow} stopOpacity=".7" />
          <stop offset="1" stopColor={glow} stopOpacity="0" />
        </radialGradient>
        <linearGradient id="bcn-sea" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#11204a" />
          <stop offset="1" stopColor="#050913" />
        </linearGradient>
      </defs>
      <rect width="1440" height="560" fill="url(#bcn-sky)" />
      {STARS.map((s, i) => (
        <circle
          key={i}
          className="bcn-star"
          style={{ animationDuration: `${s.d}s`, animationDelay: `${s.dl}s` }}
          cx={s.x}
          cy={s.y}
          r={s.r}
          fill="#fff"
          opacity={s.o}
        />
      ))}
      <circle cx="760" cy="90" r="26" fill="#dfe6ff" opacity=".85" />
      <circle cx="772" cy="82" r="24" fill="#0a1328" />
      <g className="bcn-beam">
        <path d="M1086 196 L-200 40 L-200 330 Z" fill="url(#bcn-beam)" opacity=".55" />
      </g>
      <path d="M1010 470 L1040 210 L1132 210 L1162 470 Z" fill="#e9e2d0" />
      <path
        d="M1033 270 L1139 270 L1144 312 L1028 312 Z M1022 360 L1150 360 L1155 404 L1017 404 Z"
        fill="#d64b1c"
      />
      <path d="M1086 210 L1132 210 L1162 470 L1086 470Z" fill="#000" opacity=".22" />
      <rect x="1030" y="196" width="112" height="14" rx="3" fill="#1b223a" />
      <rect x="1050" y="150" width="72" height="48" rx="6" fill="#1b223a" />
      <rect x="1058" y="158" width="56" height="34" rx="4" fill={core} />
      <circle className="bcn-flash" cx="1086" cy="175" r="44" fill="url(#bcn-glow)" />
      <path d="M1044 152 L1086 118 L1128 152Z" fill="#d64b1c" />
      <path d="M930 470 Q980 430 1040 452 Q1110 420 1190 456 Q1250 440 1300 470Z" fill="#0b1020" />
      <rect y="458" width="1440" height="102" fill="url(#bcn-sea)" />
      {WAVES.map((w) => (
        <g key={w.s} className="bcn-wave" style={{ animationDuration: `${w.s}s` }}>
          <path d={w.d} fill={w.fill} />
        </g>
      ))}
      <path d="M1086 470 L1040 560 L1132 560Z" fill={glow} opacity=".08" />
    </svg>
  );
}

const BOATS: (Keeper & { left: string; bottom: number; delay: number })[] = [
  { kind: "sniper", name: "Sharp", left: "56%", bottom: 92, delay: 0 },
  { kind: "rocket", name: "Moonshot", left: "70%", bottom: 70, delay: 0.8 },
  { kind: "hunter", name: "Momentum", left: "84%", bottom: 100, delay: 1.6 },
];

function Boat({ b }: { b: (typeof BOATS)[number] }) {
  return (
    <div
      className="bcn-boat"
      style={{ left: b.left, bottom: b.bottom, animationDelay: `${b.delay}s` }}
      aria-hidden
    >
      <span className="bcn-boat-bot">
        <PixelBot kind={b.kind} name={b.name} />
      </span>
      <svg className="bcn-hull" viewBox="0 0 96 30">
        <path d="M2 6 H94 L80 28 H16 Z" fill="#d64b1c" />
        <path d="M2 6 H94 L92 10 H4Z" fill="#ffd36b" opacity=".8" />
      </svg>
    </div>
  );
}

function useNarrow(px: number) {
  const q = `(max-width: ${px}px)`;
  const [narrow, setNarrow] = useState(() => typeof matchMedia === "function" && matchMedia(q).matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const m = matchMedia(q);
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [q]);
  return narrow;
}

/** The weather as a sentence: the hero's headline and its lead. */
export function weatherWords(w: MarketWeather | null): { head: ReactNode; lead: string } {
  if (!w) return { head: "Reading the weather…", lead: "" };
  const now = w.recentRatePct;
  const week = w.trailingRatePct;
  const by = w.ratio === null ? null : Math.round(Math.abs(w.ratio - 1) * 100);
  if (w.condition === "unknown" || now === null)
    return {
      head: "Too early to read the weather.",
      lead: `Only ${w.recentGraded.toLocaleString()} launch moments graded in the last ${w.recentHours} hours, too few to read a rate from yet.`,
    };
  const base = `${pct(now, 1)} of launch moments doubled within 15 minutes over the last ${w.recentHours} hours`;
  const vs = week === null ? "." : ` against ${pct(week, 1)} over the last ${w.trailingDays} days.`;
  if (w.condition === "normal")
    return {
      head: (
        <>
          The market is running <em>steady</em>.
        </>
      ),
      lead: `${base}${vs}`,
    };
  return {
    head: (
      <>
        Launches are running <em>{CONDITION_WORD[w.condition]}</em>.
      </>
    ),
    lead:
      by !== null && week !== null
        ? `New coins are doubling within 15 minutes ${by}% ${w.condition === "hot" ? "more" : "less"} often than over the last ${w.trailingDays} days: ${pct(now, 1)} in the last ${w.recentHours} hours against ${pct(week, 1)}.`
        : `${base}${vs}`,
  };
}

/** The best hour for 2x on the reader's clock, from hour-of-day rows. */
export function bestHour(h: HourOfDayData | null | undefined): { row: HourRow; label: string } | null {
  if (!h || h.days === 0) return null;
  const clock = localClock();
  const { hours, minutes } = localHours(h, clock);
  const best = hourStats(hours).best2x;
  return best ? { row: best, label: hourSpan(best.hour, minutes) } : null;
}

/** A window's switch label: "24h", "7d", or "All" for everything kept (0). */
export const windowLabel = (days: number) => (days === 0 ? "All" : days === 1 ? "24h" : `${days}d`);
/** A window in words: "24 hours", "14 days", "all the history kept". */
export const spanOf = (days: number) =>
  days === 0 ? "all the history kept" : days === 1 ? "24 hours" : `${days} days`;

/**
 * A chapter's own window, which follows the hero's switch: picking there resets every chapter to
 * that window, or to `fallback` where the chapter doesn't offer it; picking here moves only this
 * chapter until the hero's switch moves again.
 */
export function useChapterWindow(hero: number, windows: readonly number[], fallback: number) {
  const [picked, setPicked] = useState<{ hero: number; days: number } | null>(null);
  const days = picked && picked.hero === hero ? picked.days : windows.includes(hero) ? hero : fallback;
  return [days, (d: number) => setPicked({ hero, days: d })] as const;
}

/** A chapter's window switch, beside its title. */
export function WindowSwitch({
  windows,
  days,
  onDays,
  label,
}: {
  windows: readonly number[];
  days: number;
  onDays: (d: number) => void;
  label: string;
}) {
  return (
    <div className="segmented small bcn-win" role="tablist" aria-label={label}>
      {windows.map((w) => (
        <button
          key={w}
          type="button"
          role="tab"
          aria-selected={w === days}
          className={w === days ? "on" : ""}
          onClick={() => onDays(w)}
        >
          {windowLabel(w)}
        </button>
      ))}
    </div>
  );
}

/** The tab's first screen: the scene, the weather in words, the window switch and four buoys. */
export function BeaconHero({
  base,
  days,
  windows,
  onDays,
  actions,
}: {
  base: string;
  days: number;
  windows: readonly number[];
  onDays: (d: number) => void;
  actions?: ReactNode;
}) {
  const narrow = useNarrow(860);
  const weather = usePolling<MarketWeather>(`${base}/weather`, 300_000).data;
  const d = usePolling<MarketLighthouse>(lighthousePath(base, days), 300_000).data;
  const words = weatherWords(weather);
  const span = spanOf(days);
  const best = bestHour(d?.screened.byHourOfDay);
  const rugs = d?.safetyScreen?.rejectedPct ?? null;
  const asOf = d?.computedAt
    ? new Date(d.computedAt).toLocaleString([], {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;
  return (
    <header className={`bcn-hero${weather ? ` ${weather.condition}` : ""}`}>
      <BeaconScene condition={weather?.condition ?? "unknown"} narrow={narrow} />
      {BOATS.map((b) => (
        <Boat key={b.name} b={b} />
      ))}
      <div className="bcn-copy">
        <div className="bcn-eyebrow">Lighthouse{asOf ? ` · as of ${asOf}` : ""}</div>
        <h2 className="bcn-title">{words.head}</h2>
        {words.lead && <p className="bcn-lead">{words.lead}</p>}
        <div className="bcn-row">
          <div className="bcn-seg" role="tablist" aria-label="Window for every chapter">
            {windows.map((w) => (
              <button
                key={w}
                role="tab"
                aria-selected={w === days}
                className={w === days ? "on" : ""}
                onClick={() => onDays(w)}
              >
                {windowLabel(w)}
              </button>
            ))}
          </div>
          {weather && (
            <ShareButton
              title="Market weather"
              fileName="trenchscanner-market-weather"
              caption={`TrenchScanner market weather: ${weather.condition === "unknown" ? "too early to read" : `${CONDITION_WORD[weather.condition]} market`}, last ${weather.recentHours} hours`}
              render={() => import("./lighthouseCards").then((m) => m.renderWeatherCard(weather))}
            />
          )}
          {actions}
        </div>
      </div>
      <div className="bcn-buoys">
        <Buoy
          value={d ? pct(d.screened.hit2xPct, 1) : "–"}
          label={`of screened tokens hit 2x, last ${span}`}
        />
        <Buoy value={rugs === null ? "–" : pct(rugs, 1)} label="turned away as Probable Rugs" tone="bad" />
        <Buoy value={d ? d.reads.described.toLocaleString() : "–"} label="new coins read by TokenSage" />
        <Buoy
          value={best ? best.label : "–"}
          label={
            best
              ? `best hour for 2x, ${pct(best.row.hit2xPct, 1)}`
              : `best hour, once ${MIN_HOUR_GRADED} are graded`
          }
          tone="beam"
        />
      </div>
    </header>
  );
}

function Buoy({ value, label, tone }: { value: string; label: string; tone?: "bad" | "beam" }) {
  return (
    <div className="bcn-buoy">
      <b className={`num${tone ? ` ${tone}` : ""}`}>{value}</b>
      <span>{label}</span>
    </div>
  );
}

export interface ChapterLink {
  id: string;
  label: string;
}

/**
 * The chapters' sticky rail. Buttons that scroll, not #anchors: the app routes on the hash, so
 * an anchor would leave the tab.
 */
export function ChapterRail({ chapters }: { chapters: ChapterLink[] }) {
  const [on, setOn] = useState(chapters[0]?.id ?? "");
  useEffect(() => {
    if (typeof IntersectionObserver !== "function") return;
    const io = new IntersectionObserver(
      (es) => {
        const seen = es
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (seen[0]) setOn(seen[0].target.id);
      },
      { rootMargin: "-20% 0px -70% 0px" },
    );
    for (const c of chapters) {
      const el = document.getElementById(c.id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [chapters]);
  return (
    <nav className="bcn-rail" aria-label="Chapters">
      {chapters.map((c, i) => (
        <button
          key={c.id}
          type="button"
          className={c.id === on ? "on" : ""}
          aria-current={c.id === on ? "true" : undefined}
          onClick={() =>
            document.getElementById(c.id)?.scrollIntoView({ behavior: "smooth", block: "start" })
          }
        >
          <i>{String(i + 1).padStart(2, "0")}</i>
          {c.label}
        </button>
      ))}
    </nav>
  );
}

/** One chapter: its number, title and keeper bot with a line on what the numbers say, then the cards. */
export function Chapter({
  id,
  n,
  title,
  keeper,
  say,
  tools,
  children,
}: {
  id: string;
  n: number;
  title: string;
  keeper: Keeper;
  say?: ReactNode;
  /** The chapter's window switch, under its title. */
  tools?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="bcn-chapter" id={id} aria-labelledby={`${id}-h`}>
      <div className="bcn-side">
        <div className="bcn-num">Chapter {String(n).padStart(2, "0")}</div>
        <h2 id={`${id}-h`}>{title}</h2>
        {tools && <div className="bcn-side-tools">{tools}</div>}
        {say && (
          <div className="bcn-keeper">
            <span className="bcn-keeper-bot" aria-hidden>
              <PixelBot kind={keeper.kind} name={keeper.name} />
            </span>
            <p className="bcn-bubble">{say}</p>
          </div>
        )}
      </div>
      <div className="bcn-cards">{children}</div>
    </section>
  );
}

/**
 * The hour-of-day 2x rate as a 24-spoke clock under a turning beam: the longer and brighter the
 * wedge, the more often that hour's tokens doubled; the best hour burns ember. Thin hours stay faint.
 */
export function BeamClock({ hours, minutes, label }: { hours: HourRow[]; minutes: number; label: string }) {
  const size = 300;
  const c = size / 2;
  const r0 = size * 0.17;
  const r1 = size * 0.42;
  const best = hourStats(hours).best2x;
  const P = (a: number, r: number) =>
    `${(c + r * Math.cos(a)).toFixed(1)} ${(c + r * Math.sin(a)).toFixed(1)}`;
  return (
    <div className="bcn-clock" role="img" aria-label={label}>
      <span className="bcn-clock-sweep" aria-hidden />
      <svg viewBox={`0 0 ${size} ${size}`} aria-hidden>
        {[0.33, 0.66, 1].map((f) => (
          <circle key={f} cx={c} cy={c} r={r0 + (r1 - r0) * f} className="bcn-clock-ring" />
        ))}
        {clockWedges(hours).map((w, i) => {
          const rr = r0 + (r1 - r0) * w.reach;
          const cls = w.kind === "solid" ? "" : w.kind;
          return (
            <path
              key={w.row.hour}
              className={`bcn-wedge ${cls}`}
              style={{
                animationDelay: `${i * 35}ms`,
                opacity: w.kind === "thin" ? 0.25 : 0.45 + 0.55 * w.reach,
              }}
              d={`M${P(w.a0, r0)} L${P(w.a0, rr)} A${rr} ${rr} 0 0 1 ${P(w.a1, rr)} L${P(w.a1, r0)} A${r0} ${r0} 0 0 0 ${P(w.a0, r0)}Z`}
            />
          );
        })}
        {[0, 6, 12, 18].map((h) => {
          // On the hour's boundary, where that time of day falls: wedge h runs from it to h+1.
          const a = clockAngle(h);
          return (
            <text
              key={h}
              x={c + (r1 + 15) * Math.cos(a)}
              y={c + (r1 + 15) * Math.sin(a) + 4}
              textAnchor="middle"
              className="bcn-clock-tick"
            >
              {minutes ? clockHour(h, minutes) : String(h).padStart(2, "0")}
            </text>
          );
        })}
        <text x={c} y={c - 2} textAnchor="middle" className="bcn-clock-big">
          {best ? hourSpan(best.hour, minutes) : "–"}
        </text>
        <text x={c} y={c + 16} textAnchor="middle" className="bcn-clock-sub">
          {best ? `best hour · ${pct(best.hit2xPct, 1)}` : "too few graded yet"}
        </text>
      </svg>
    </div>
  );
}
