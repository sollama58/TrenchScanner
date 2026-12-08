import { useEffect, useMemo, useRef, useState } from "react";
import type { CardField, FeedAppearance, NarrativeNoteReadiness, QuickLink } from "../api";
import {
  CARD_FIELD_GROUPS,
  HIDE_BELOW_MCAP,
  PRESETS,
  QUICK_LINK_SITES,
  BUBBLE_REFRESH_CHOICES,
  SWATCHES,
  sameAppearance,
  setAppearance,
  useAppearance,
  useAppearanceSave,
  withPreset,
} from "../appearance";
import { FIB_LEVELS } from "../chartDrawings";
import { CHART_INDICATOR_IDS, type ChartIndicatorId } from "../chartEvents";
import { useNarrativeNoteReadiness } from "../narrativeNote";
import { useIsAdmin } from "../session";
import { CheckIcon, PlusIcon } from "./Icons";

/** The bubble maps' names that can be shown or hidden kind by kind (user ask 2026-10-16). */
const NAME_KINDS = [
  ["bubbleNamesPumpfun", "Pump.fun names"],
  ["bubbleNamesHelius", "Helius names"],
  ["bubbleNamesFomo", "FOMO names"],
] as const;

/** The card presets: a starting point for spacing, layout and fields that keeps theme and colors. */
export function PresetPicker() {
  const look = useAppearance();
  const activePreset = PRESETS.find((p) => sameAppearance(withPreset(look, p.look), look))?.id ?? null;
  return (
    <>
      <div className="preset-options">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`sound-option${activePreset === p.id ? " on" : ""}`}
            aria-pressed={activePreset === p.id}
            onClick={() => setAppearance(withPreset(look, p.look))}
          >
            <strong>{p.label}</strong>
            <small className="muted">{p.hint}</small>
          </button>
        ))}
      </div>
      <p className="faint small">Presets keep your theme and colors.</p>
    </>
  );
}

/** The cards' spacing, columns, sizes and corners. */
export function CardLayoutControls() {
  const look = useAppearance();
  return (
    <>
      <Choice
        label="Spacing"
        value={look.density}
        options={[
          ["compact", "Compact"],
          ["cozy", "Standard"],
          ["roomy", "Roomy"],
        ]}
        onChange={(density) => setAppearance({ density })}
      />
      <Choice
        label="Columns on a computer"
        value={String(look.columns)}
        options={[
          ["0", "Auto"],
          ["1", "1"],
          ["2", "2"],
          ["3", "3"],
          ["4", "4"],
        ]}
        onChange={(c) => setAppearance({ columns: Number(c) })}
      />
      {look.columns === 0 && (
        <Choice
          label="Card width"
          value={look.cardWidth}
          options={[
            ["narrow", "Narrow"],
            ["normal", "Standard"],
            ["wide", "Wide"],
          ]}
          onChange={(cardWidth) => setAppearance({ cardWidth })}
        />
      )}
      <Choice
        label="Columns on a phone"
        value={String(look.phoneColumns)}
        options={[
          ["1", "1"],
          ["2", "2"],
        ]}
        onChange={(c) => setAppearance({ phoneColumns: Number(c) })}
      />
      <TextSize value={look.textSize} onCommit={(textSize) => setAppearance({ textSize })} />
      <Choice
        label="Corners"
        value={look.corners}
        options={[
          ["square", "Square"],
          ["rounded", "Rounded"],
          ["round", "Round"],
        ]}
        onChange={(corners) => setAppearance({ corners })}
      />
      <Choice
        label="Token image"
        value={look.avatar}
        options={[
          ["small", "Small"],
          ["normal", "Standard"],
          ["large", "Large"],
        ]}
        onChange={(avatar) => setAppearance({ avatar })}
      />
      <label className="check">
        <input
          type="checkbox"
          checked={look.learningNote}
          onChange={() => setAppearance({ learningNote: !look.learningNote })}
        />
        &ldquo;Learning from…&rdquo; note under the feed
      </label>
    </>
  );
}

/** The Live feed's market cap line: alerts that fell below it are hidden from view. */
export function HideAlertsControls() {
  const look = useAppearance();
  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          checked={look.hideBelowMcap}
          onChange={() => setAppearance({ hideBelowMcap: !look.hideBelowMcap })}
        />
        Hide alerts on the Live feed whose market cap has fallen below
      </label>
      <McapLine
        value={look.hideBelowMcapUsd}
        on={look.hideBelowMcap}
        onCommit={(hideBelowMcapUsd) => setAppearance({ hideBelowMcapUsd })}
      />
      <p className="faint small check-hint">
        Only hides them from view. Stats, hit rates and grading still count every alert.
      </p>
    </>
  );
}

/** Where a card setting shows on the card, so the Customize preview can light that part up. */
export type CardZone = "header" | "prices" | "tiles" | "extras";

const ZONE_OF_GROUP: Record<string, CardZone> = {
  Header: "header",
  "Price boxes": "prices",
  "Stat tiles": "tiles",
  Extras: "extras",
};

/** The card fields with a switch of their own (off by default) besides the hidden list. */
type OptInKey =
  "reasons" | "sniperTop10" | "largest" | "kolBundled" | "transferred" | "devTile" | "feesBadge";

/** Which card fields show, and the switch for each (several are opt-in flags of their own). */
export function useCardFields() {
  const look = useAppearance();
  const hidden = useMemo(() => new Set(look.hidden), [look.hidden]);
  const shown = (f: CardField) =>
    !hidden.has(f) &&
    (f !== "reasons" || look.reasons) &&
    (f !== "sniperTop10" || look.sniperTop10) &&
    (f !== "dev" || look.devTile) &&
    (f !== "largest" || look.largest) &&
    (f !== "kolBundled" || look.kolBundled) &&
    (f !== "transferred" || look.transferred) &&
    (f !== "fees" || look.feesBadge);
  const optIn = (f: CardField): OptInKey | null =>
    f === "reasons" || f === "sniperTop10" || f === "largest" || f === "kolBundled" || f === "transferred"
      ? f
      : f === "dev"
        ? "devTile"
        : f === "fees"
          ? "feesBadge"
          : null;
  const toggle = (f: CardField) => {
    const key = optIn(f);
    if (key)
      // Opt-in: switching it on also unhides it, in case an older preset hid it.
      setAppearance({ [key]: !shown(f), hidden: look.hidden.filter((x) => x !== f) });
    else setAppearance({ hidden: hidden.has(f) ? look.hidden.filter((x) => x !== f) : [...look.hidden, f] });
  };
  /** Every field of a group on at once. */
  const showAll = (fields: readonly CardField[]) => {
    const patch: Partial<Pick<FeedAppearance, OptInKey>> = {};
    for (const f of fields) {
      const key = optIn(f);
      if (key) patch[key] = true;
    }
    setAppearance({ ...patch, hidden: look.hidden.filter((x) => !fields.includes(x)) });
  };
  return { look, shown, toggle, showAll };
}

/** One thing on the card, on (a tick) or off (a plus to add it). */
function FieldChip({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return (
    <button type="button" className={`cz-chip${on ? " on" : ""}`} aria-pressed={on} onClick={onClick}>
      {on ? <CheckIcon size={12} /> : <PlusIcon size={12} />}
      {label}
    </button>
  );
}

/**
 * What each card shows (Customize redesign, user ask 2026-12-08): the card's parts top to bottom,
 * each a row of chips with how many are on, so a part maps straight onto the preview beside it.
 * Every change calls onChange with the part it touched, for the preview to light it up.
 */
export function CardContentControls({ onChange }: { onChange?: (zone: CardZone) => void }) {
  const { look, shown, toggle, showAll } = useCardFields();
  const narrative = useNarrativeNoteReadiness();
  const narrativeShown = look.narrativeNote ?? narrative?.ready ?? false;
  const touch = (zone: CardZone, f: () => void) => () => {
    f();
    onChange?.(zone);
  };
  const extra = (zone: CardZone) =>
    zone === "header"
      ? [
          {
            key: "narrative",
            label: "Narrative agrees / warns",
            on: narrativeShown,
            flip: () => setAppearance({ narrativeNote: !narrativeShown }),
          },
          {
            key: "search",
            label: "Search button",
            on: look.cardSearch,
            flip: () => setAppearance({ cardSearch: !look.cardSearch }),
          },
        ]
      : zone === "tiles"
        ? [
            {
              key: "volume",
              label: "Volume 5m, 1h, 24h",
              on: look.volume,
              // Switching volume on also unhides it, in case an older preset hid the old tile.
              flip: () =>
                setAppearance({ volume: !look.volume, hidden: look.hidden.filter((x) => x !== "vol") }),
            },
          ]
        : [];
  return (
    <div className="cz-zones">
      {CARD_FIELD_GROUPS.map((g, i) => {
        const zone = ZONE_OF_GROUP[g.title] ?? "extras";
        const extras = extra(zone);
        const total = g.fields.length + extras.length;
        const on = g.fields.filter((f) => shown(f.id)).length + extras.filter((x) => x.on).length;
        const allFields = g.fields.every((f) => shown(f.id));
        return (
          <section key={g.title} className="cz-zone" aria-labelledby={`cz-zone-${zone}`}>
            <div className="cz-zone-head">
              <h4 id={`cz-zone-${zone}`}>
                <span className="cz-zone-n">{i + 1}</span>
                {zone === "extras" ? "Footer and extras" : g.title}
              </h4>
              <span className="faint small">
                {on} of {total} shown
                {!allFields && (
                  <>
                    {" · "}
                    <button
                      type="button"
                      className="link small"
                      onClick={touch(zone, () => showAll(g.fields.map((f) => f.id)))}
                    >
                      Show all
                    </button>
                  </>
                )}
              </span>
            </div>
            <div className="cz-chips">
              {g.fields.map((f) => (
                <FieldChip
                  key={f.id}
                  on={shown(f.id)}
                  label={f.label}
                  onClick={touch(zone, () => toggle(f.id))}
                />
              ))}
              {extras.map((x) => (
                <FieldChip key={x.key} on={x.on} label={x.label} onClick={touch(zone, x.flip)} />
              ))}
            </div>
            {zone === "header" && (
              <p className="faint small cz-zone-note">
                Narrative note:{" "}
                {look.narrativeNote === null ? (
                  <>automatic, {narrativeAutoHint(narrative)}</>
                ) : (
                  <>
                    set by you.{" "}
                    <button
                      type="button"
                      className="link"
                      onClick={touch("header", () => setAppearance({ narrativeNote: null }))}
                    >
                      Go back to automatic
                    </button>{" "}
                    ({narrativeAutoHint(narrative)})
                  </>
                )}
              </p>
            )}
            {zone === "tiles" && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={look.scoreColor}
                  onChange={touch("tiles", () => setAppearance({ scoreColor: !look.scoreColor }))}
                />
                Color the score: red for the lowest 10% of recent alerts, green for the top 10%
              </label>
            )}
          </section>
        );
      })}
      {look.hidden.length > 0 && (
        <div>
          <button type="button" className="ghost small-btn" onClick={() => setAppearance({ hidden: [] })}>
            Show everything
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The bubble maps' options (Customize, and the Pro coin window's own Customize, user ask
 * 2026-10-19), saved with the feed's appearance.
 */
export function BubbleMapControls() {
  const look = useAppearance();
  const namesSplit = NAME_KINDS.some(([key]) => look[key] !== null);
  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          checked={look.bubbleCexLinks}
          onChange={() => setAppearance({ bubbleCexLinks: !look.bubbleCexLinks })}
        />
        Bubble maps: tie together wallets funded by the same exchange
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={look.bubbleFunderLabels}
          onChange={() => setAppearance({ bubbleFunderLabels: !look.bubbleFunderLabels })}
        />
        Bubble maps: name the wallets that fund bundles on a label by their diamond
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={look.bubbleSideLinks}
          onChange={() => setAppearance({ bubbleSideLinks: !look.bubbleSideLinks })}
        />
        Bubble maps: tie KOLs&apos; probable side wallets to them
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={look.bubbleTransferLinks}
          onChange={() => setAppearance({ bubbleTransferLinks: !look.bubbleTransferLinks })}
        />
        Bubble maps: draw arrows between holders that sent the coin to each other
      </label>
      <label className="check">
        Bubble maps: redraw an open map every{" "}
        <select
          value={look.bubbleRefreshSeconds}
          onChange={(e) => setAppearance({ bubbleRefreshSeconds: Number(e.target.value) })}
        >
          {BUBBLE_REFRESH_CHOICES.map((c) => (
            <option key={c.seconds} value={c.seconds}>
              {c.label}
            </option>
          ))}
        </select>
        <span className="faint small"> (the top holders list moves with each trade)</span>
      </label>
      {/* One switch for the three kinds of name, or each on its own; any set on its own hides the
        one switch here and on the map (user ask 2026-10-16). */}
      {!namesSplit && (
        <label className="check">
          <input
            type="checkbox"
            checked={look.bubbleNameLabels}
            onChange={() => setAppearance({ bubbleNameLabels: !look.bubbleNameLabels })}
          />
          Bubble maps: show Pump.fun, FOMO and Helius names on wallets (KOLs and exchanges always show)
        </label>
      )}
      <div className="check-sub">
        <span className="faint small">
          {namesSplit
            ? "Bubble maps: names on wallets (KOLs and exchanges always show)"
            : "Or set each kind:"}
        </span>
        {NAME_KINDS.map(([key, text]) => (
          <label key={key} className="check">
            <input
              type="checkbox"
              checked={look[key] ?? look.bubbleNameLabels}
              onChange={() => setAppearance({ [key]: !(look[key] ?? look.bubbleNameLabels) })}
            />
            {text}
          </label>
        ))}
        {namesSplit && (
          <button
            type="button"
            className="link small"
            onClick={() =>
              setAppearance({ bubbleNamesPumpfun: null, bubbleNamesFomo: null, bubbleNamesHelius: null })
            }
          >
            Go back to one switch
          </button>
        )}
      </div>
    </>
  );
}

const CHART_INDICATOR_LABELS: { id: ChartIndicatorId; label: string }[] = [
  { id: "vol", label: "Volume" },
  { id: "ma20", label: "MA 20" },
  { id: "ema50", label: "EMA 50" },
  { id: "bb", label: "Bollinger Bands" },
  { id: "rsi", label: "RSI" },
];

/** The token chart's defaults (Customize, and the Pro coin window's own Customize). */
export function ChartControls() {
  const look = useAppearance();
  const admin = useIsAdmin();
  const toggleIndicator = (id: ChartIndicatorId) => {
    const has = look.chartIndicators.includes(id);
    setAppearance({
      chartIndicators: CHART_INDICATOR_IDS.filter((k) =>
        k === id ? !has : look.chartIndicators.includes(k),
      ),
    });
  };
  const toggleFib = (lv: number) => {
    const has = look.chartFibLevels.some((n) => Math.abs(n - lv) < 1e-6);
    const next = has
      ? look.chartFibLevels.filter((n) => Math.abs(n - lv) >= 1e-6)
      : [...look.chartFibLevels, lv].sort((a, b) => a - b);
    if (!next.length) return;
    setAppearance({ chartFibLevels: next });
  };
  return (
    <div className="field-group">
      <h4>Token chart</h4>
      <Choice
        label="Chart type"
        value={look.chartStyle}
        options={[
          ["line", "Line"],
          ["candles", "Candles"],
        ]}
        onChange={(chartStyle) => setAppearance({ chartStyle })}
      />
      <div role="group" aria-label="Chart indicators">
        {CHART_INDICATOR_LABELS.map((i) => (
          <label key={i.id} className="check">
            <input
              type="checkbox"
              checked={look.chartIndicators.includes(i.id)}
              onChange={() => toggleIndicator(i.id)}
            />
            {i.label}
          </label>
        ))}
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={look.chartLogScale}
          onChange={() => setAppearance({ chartLogScale: !look.chartLogScale })}
        />
        Log scale
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={look.chartShowDrawings}
          onChange={() => setAppearance({ chartShowDrawings: !look.chartShowDrawings })}
        />
        Show drawings
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={look.chartTrendExtend}
          onChange={() => setAppearance({ chartTrendExtend: !look.chartTrendExtend })}
        />
        Extend trendlines past their points
      </label>
      <div className="cm-scale">
        <span>Fibonacci levels</span>
        <div className="segmented small wrap" role="group" aria-label="Fibonacci levels">
          {FIB_LEVELS.map((lv) => {
            const on = look.chartFibLevels.some((n) => Math.abs(n - lv) < 1e-6);
            return (
              <button
                key={lv}
                type="button"
                className={on ? "on" : ""}
                aria-pressed={on}
                onClick={() => toggleFib(lv)}
              >
                {lv}
              </button>
            );
          })}
        </div>
      </div>
      {/* Admins only while it is tried out (user ask 2026-10-18). */}
      {admin && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={look.chartPathing}
              onChange={() => setAppearance({ chartPathing: !look.chartPathing })}
            />
            Predicted price path <span className="sage-tag">Experimental</span>
          </label>
          <p className="faint small">
            A dotted line for the next minute in 5-second steps, guessed from the last minute&apos;s
            second-by-second price, with a shaded band for its usual miss. A statistical guess, not advice: in
            backtests it is wrong often. Shown on a live chart only.
          </p>
        </>
      )}
    </div>
  );
}

/**
 * Theme, colors and the stat tiles' coloring: one look for Cards and Scope, so both Customize
 * windows show these same controls (user ask 2026-10-19), saved to the account.
 */
export function ThemeAndColors({ cards = true }: { cards?: boolean }) {
  const look = useAppearance();
  return (
    <>
      <Choice
        label="Theme"
        value={look.theme}
        options={[
          ["auto", "Match device"],
          ["dark", "Dark"],
          ["light", "Light"],
        ]}
        onChange={(theme) => setAppearance({ theme })}
      />
      <ColorRow
        label="Wins"
        hint="Won cards, Peak and up moves"
        value={look.win}
        onChange={(win) => setAppearance({ win })}
      />
      <ColorRow
        label="Losses"
        hint="Missed cards, down moves and risky wallet tiles"
        value={look.loss}
        onChange={(loss) => setAppearance({ loss })}
      />
      <ColorRow
        label="Model alerts"
        hint="Model pills and reasons"
        value={look.accent}
        onChange={(accent) => setAppearance({ accent })}
      />
      <ColorRow
        label="Your filter"
        hint="Your filter's pill"
        value={look.mine}
        onChange={(mine) => setAppearance({ mine })}
      />
      {/* The outline is the cards' own; Scope's rows have none. */}
      {cards && (
        <>
          <ColorRow
            label="Card outline"
            hint="Around each card while its alert is still grading (A is a neutral grey)"
            value={look.outline}
            onChange={(outline) => setAppearance({ outline })}
          />
          <label className="check">
            <input
              type="checkbox"
              checked={look.outlineResult}
              onChange={() => setAppearance({ outlineResult: !look.outlineResult })}
            />
            Mark graded cards: a thin green or red line along the top when an alert passes or fails
          </label>
        </>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={look.tileColors}
          onChange={() => setAppearance({ tileColors: !look.tileColors })}
        />
        Color the stat tiles&apos; readings: from the lower color, through the median, to the upper color at
        the safety screen&apos;s cutoff
      </label>
      {look.tileColors && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={look.tileFill}
              onChange={() => setAppearance({ tileFill: !look.tileFill })}
            />
            Color the whole tile, not only the reading
          </label>
          <ColorRow
            label="Tiles: lower"
            hint="Well inside the cutoff (A is your Wins color)"
            value={look.tileLow}
            onChange={(tileLow) => setAppearance({ tileLow })}
          />
          <ColorRow
            label="Tiles: median"
            hint="Halfway to the cutoff (A is amber)"
            value={look.tileMid}
            onChange={(tileMid) => setAppearance({ tileMid })}
          />
          <ColorRow
            label="Tiles: upper"
            hint="At the safety screen's cutoff (A is your Losses color)"
            value={look.tileHigh}
            onChange={(tileHigh) => setAppearance({ tileHigh })}
          />
        </>
      )}
    </>
  );
}

/** Which quick-link sites show, on the cards and on Scope's rows (both Customize windows). */
export function QuickLinkChecks() {
  const look = useAppearance();
  const toggleQuickLink = (id: QuickLink) =>
    setAppearance({
      // Kept in the listed order, so the card's links don't shuffle as they're switched.
      quickLinks: QUICK_LINK_SITES.map((l) => l.id).filter((x) =>
        x === id ? !look.quickLinks.includes(id) : look.quickLinks.includes(x),
      ),
    });
  return (
    <>
      {QUICK_LINK_SITES.map((l) => (
        <label key={l.id} className="check">
          <input
            type="checkbox"
            checked={look.quickLinks.includes(l.id)}
            onChange={() => toggleQuickLink(l.id)}
          />
          {l.id === "terminal" ? "Trading Terminal (Padre)" : l.label}
        </label>
      ))}
    </>
  );
}

export function SaveNote({ save }: { save: ReturnType<typeof useAppearanceSave> }) {
  if (save.state === "idle") return null;
  return (
    <small
      className={`save-note ${save.state === "error" ? "error" : "faint"}`}
      role="status"
      title={save.state === "error" ? save.message : undefined}
    >
      {save.state === "saving"
        ? "Saving…"
        : save.state === "saved"
          ? "Saved to your account"
          : "Couldn't save to your account; kept on this device"}
    </small>
  );
}

/** A labelled row of choices (a segmented control). */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <div className="choice-row">
      <span className="small muted">{label}</span>
      <div className="segmented small" role="radiogroup" aria-label={label}>
        {options.map(([v, text]) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={value === v}
            className={value === v ? "on" : ""}
            onClick={() => onChange(v)}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

/** One color: swatches, a free picker, and back to the theme's own. */
function ColorRow({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: string | null;
  onChange: (v: string | null) => void;
}) {
  // The native picker fires on every drag step; show those here and save once it is let go.
  const [draft, setDraft] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const commit = useRef(onChange);
  commit.current = onChange;
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const done = () => {
      setDraft(null);
      commit.current(el.value);
    };
    el.addEventListener("change", done);
    return () => el.removeEventListener("change", done);
  }, []);
  const shown = draft ?? value;
  return (
    <div className="color-row">
      <div className="color-label">
        <span className="small">{label}</span>
        <small className="faint">{hint}</small>
      </div>
      <div className="swatches" role="radiogroup" aria-label={`${label} color`}>
        <button
          type="button"
          role="radio"
          aria-checked={shown === null}
          className={`swatch swatch-default${shown === null ? " on" : ""}`}
          title="Theme default"
          aria-label="Theme default"
          onClick={() => onChange(null)}
        >
          A
        </button>
        {SWATCHES.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={shown === c}
            className={`swatch${shown === c ? " on" : ""}`}
            style={{ background: c }}
            title={c}
            aria-label={c}
            onClick={() => onChange(c)}
          />
        ))}
        <label
          className={`swatch swatch-custom${shown !== null && !SWATCHES.includes(shown) ? " on" : ""}`}
          title="Pick any color"
          style={shown !== null && !SWATCHES.includes(shown) ? { background: shown } : undefined}
        >
          <input
            ref={inputRef}
            type="color"
            value={shown ?? "#8b5cf6"}
            aria-label={`${label}: pick any color`}
            onChange={(e) => setDraft(e.target.value)}
          />
          +
        </label>
      </div>
    </div>
  );
}

/** Text size: the slider moves freely and saves when let go. */
function TextSize({ value, onCommit }: { value: number; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const ref = useRef<HTMLInputElement>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const done = () => commit.current(Number(el.value));
    el.addEventListener("change", done);
    return () => el.removeEventListener("change", done);
  }, []);
  return (
    <label className="volume text-size">
      <span className="small muted">Text size</span>
      <input
        ref={ref}
        type="range"
        min={85}
        max={125}
        step={5}
        value={draft}
        aria-label="Card text size"
        onChange={(e) => setDraft(Number(e.target.value))}
      />
      <span className="num small volume-value">{draft}%</span>
      <small className="faint text-size-note">Phones go up to 105% so numbers aren&apos;t cut short.</small>
    </label>
  );
}

/** The "hide below" market cap: the slider moves freely and saves when let go. */
function McapLine({ value, on, onCommit }: { value: number; on: boolean; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const ref = useRef<HTMLInputElement>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const done = () => commit.current(Number(el.value));
    el.addEventListener("change", done);
    return () => el.removeEventListener("change", done);
  }, []);
  return (
    <label className={`volume mcap-line${on ? "" : " off"}`}>
      <span className="small muted">Market cap</span>
      <input
        ref={ref}
        type="range"
        min={HIDE_BELOW_MCAP.min}
        max={HIDE_BELOW_MCAP.max}
        step={HIDE_BELOW_MCAP.step}
        value={draft}
        aria-label="Hide alerts below this market cap"
        aria-valuetext={`$${draft / 1000}K`}
        onChange={(e) => setDraft(Number(e.target.value))}
      />
      <span className="num small volume-value">${draft / 1000}K</span>
    </label>
  );
}

/** What the automatic Narrative default is doing, and why. */
function narrativeAutoHint(n: NarrativeNoteReadiness | null): string {
  if (!n) return "off until the Narrative model's record loads.";
  const rule = `turns on once the Narrative model's ${n.windowDays}-day 2x hit rate is reliably above ${n.minRatePct}% (the bottom of its 90% range, on at least ${n.minGraded} graded alerts), and off once it is reliably below`;
  const range =
    n.lowerPct != null && n.upperPct != null
      ? ` (range ${n.lowerPct.toFixed(0)}-${n.upperPct.toFixed(0)}%)`
      : "";
  const record =
    n.winRatePct === null
      ? "no graded alerts yet"
      : `${n.winRatePct.toFixed(0)}%${range} over ${n.graded} graded alert${n.graded === 1 ? "" : "s"}`;
  return n.ready ? `on, ${record}. It ${rule}.` : `off for now, ${record}. It ${rule}.`;
}
