import { useEffect, useRef, useState } from "react";
import { post, type AppConfig, type FilterInput, type FilterPreview } from "../api";
import { pct, usd } from "../format";
import {
  GROUPS,
  LAUNCHPAD_CHOICES,
  criteriaLines,
  narrativeCriteriaLines,
  shownValue,
  type FieldSpec,
} from "../filterFields";
import {
  SAFETY_SLIDERS,
  WIZARD_STEPS,
  applySafetyLevel,
  draftProblem,
  groupSetCount,
  previewCriteria,
  safetyLevel,
  uncheckedText,
  type WizardStepId,
} from "../filterWizard";
import { FILTER_COLORS, FILTER_ICONS, filterCardStyle } from "../filterStyle";
import { FilterGlyph } from "../components/FilterBadge";
import { ScoreExplainer } from "../components/ScoreExplainer";
import { ArrowRightIcon, CheckIcon, ChevronRightIcon, CloseIcon } from "../components/Icons";

const SAFETY = GROUPS.find((g) => g.title === "Safety")!;
const MOMENTUM = GROUPS.find((g) => g.title === "Momentum")!;
const AGE = GROUPS.find((g) => g.title === "Age")!;

/**
 * The New / Edit filter modal (Filters tab design A, 2026-12-08): six steps in a native modal
 * dialog, a step rail on the left that jumps anywhere, and Back / Next below. Only the name and the
 * market cap range are required. Editing a filter can save from any step.
 */
export function FilterWizard({
  draft,
  isNew,
  config,
  busy,
  onChange,
  onClose,
  onSave,
  saveError,
}: {
  draft: FilterInput;
  isNew: boolean;
  config: AppConfig | null;
  busy: boolean;
  onChange: (d: FilterInput) => void;
  onClose: () => void;
  onSave: () => void;
  saveError: string | null;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<WizardStepId>("look");
  const [problem, setProblem] = useState<string | null>(null);
  const [previewHours, setPreviewHours] = useState<24 | 168>(24);
  const preview = useFilterPreview(draft, previewHours);
  const index = WIZARD_STEPS.findIndex((s) => s.id === step);
  const next = WIZARD_STEPS[index + 1];
  const prev = index > 0 ? WIZARD_STEPS[index - 1] : undefined;

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const set = <K extends keyof FilterInput>(key: K, value: FilterInput[K]) => {
    setProblem(null);
    onChange({ ...draft, [key]: value });
  };

  const save = () => {
    const p = draftProblem(draft);
    if (p) {
      setStep(p.step);
      setProblem(p.text);
      return;
    }
    onSave();
  };

  const summaries: Record<WizardStepId, string> = {
    look: draft.name.trim() || "No name yet",
    market: `${usd(draft.mcapMin)}–${usd(draft.mcapMax)}${
      draft.launchpads.length
        ? ` · ${draft.launchpads.map((l) => LAUNCHPAD_CHOICES.find((c) => c.id === l)?.label ?? l).join(", ")}`
        : ""
    }`,
    safety: { standard: "Standard", strict: "Strict", custom: "Custom" }[safetyLevel(draft)],
    momentum: setCountText(groupSetCount(draft, "Momentum")),
    narrative: setCountText((draft.narrativeKeywords.length ? 1 : 0) + narrativeCriteriaLines(draft).length),
    review: isNew ? "Check and create" : "Check and save",
  };

  return (
    <dialog
      ref={ref}
      className="about-modal sheet-modal fw-modal"
      aria-labelledby="fw-title"
      style={filterCardStyle(draft.color) as React.CSSProperties}
      onCancel={(e) => {
        // Escape mid-save would drop the draft and leave a failed save nowhere to show.
        if (busy) e.preventDefault();
      }}
      onClose={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        className="fw"
        onSubmit={(e) => {
          e.preventDefault();
          if (next && isNew) setStep(next.id);
          else save();
        }}
      >
        <header className="fw-head">
          <span className="fw-glyph" aria-hidden="true">
            <FilterGlyph icon={draft.icon} size={18} />
          </span>
          <div className="fw-head-text">
            <h2 id="fw-title">
              {isNew ? "New filter" : "Edit filter"}
              {draft.name.trim() ? `: ${draft.name}` : ""}
            </h2>
            <span className="muted small">
              Step {index + 1} of {WIZARD_STEPS.length} · only the name and market cap are required
            </span>
          </div>
          <button
            type="button"
            className="ghost icon-btn"
            onClick={onClose}
            aria-label="Close"
            disabled={busy}
          >
            <CloseIcon size={16} />
          </button>
        </header>

        <div className="fw-main">
          <nav className="fw-rail" aria-label="Steps">
            <ol>
              {WIZARD_STEPS.map((s, i) => {
                const state = s.id === step ? "now" : i < index ? "done" : "todo";
                return (
                  <li key={s.id}>
                    <button
                      type="button"
                      className={`fw-step ${state}`}
                      aria-current={s.id === step ? "step" : undefined}
                      onClick={() => setStep(s.id)}
                    >
                      <span className="fw-dot num" aria-hidden="true">
                        {state === "done" ? <CheckIcon size={13} /> : i + 1}
                      </span>
                      <span className="fw-step-text">
                        <span className="fw-step-title">{s.title}</span>
                        <span className="fw-step-sub">{summaries[s.id]}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>

          <div className="fw-body">
            {step === "look" && <LookStep draft={draft} set={set} />}
            {step === "market" && <MarketStep draft={draft} set={set} config={config} />}
            {step === "safety" && <SafetyStep draft={draft} set={set} onChange={onChange} />}
            {step === "momentum" && (
              <section className="fw-section">
                <StepHead title="Momentum" text={`${MOMENTUM.blurb} Leave a field blank to ignore it.`} />
                <div className="grid2">
                  {MOMENTUM.fields.map((f) => (
                    <NumberInput key={f.key} f={f} draft={draft} set={set} />
                  ))}
                </div>
              </section>
            )}
            {step === "narrative" && <NarrativeStep draft={draft} set={set} config={config} />}
            {step === "review" && <ReviewStep draft={draft} set={set} isNew={isNew} preview={preview} />}
          </div>
        </div>

        <footer className="fw-foot">
          <div className="fw-foot-note">
            {problem || saveError ? (
              <p className="error small" role="alert">
                {problem ?? `Couldn't save: ${saveError}`}
              </p>
            ) : (
              <PreviewLine preview={preview} hours={previewHours} onHours={setPreviewHours} />
            )}
          </div>
          <div className="row gap-s">
            {prev && (
              <button type="button" onClick={() => setStep(prev.id)} disabled={busy}>
                Back
              </button>
            )}
            {next && (
              <button
                type="button"
                className={isNew ? "primary" : undefined}
                onClick={() => setStep(next.id)}
                disabled={busy}
              >
                Next: {next.title} <ArrowRightIcon size={14} />
              </button>
            )}
            {(!next || !isNew) && (
              <button type="button" className="primary" onClick={save} disabled={busy}>
                {busy ? "Saving…" : isNew ? "Create filter" : "Save changes"}
              </button>
            )}
          </div>
        </footer>
      </form>
    </dialog>
  );
}

function setCountText(n: number): string {
  return n === 0 ? "Not set" : `${n} set`;
}

type Setter = <K extends keyof FilterInput>(key: K, value: FilterInput[K]) => void;

function StepHead({ title, text }: { title: string; text: string }) {
  return (
    <div className="fw-step-head">
      <h3>{title}</h3>
      <p className="muted">{text}</p>
    </div>
  );
}

function LookStep({ draft, set }: { draft: FilterInput; set: Setter }) {
  return (
    <section className="fw-section">
      <StepHead
        title="Name & look"
        text="A name, and the color and icon its alerts wear on the Live tab. Leave both on Default to keep your Customize look."
      />
      <div className="fw-look-preview" aria-hidden="true">
        <span className="fw-look-card">
          <span className="fw-look-coin" />
          <span className="fw-look-text">
            <strong>$TOKEN</strong>
            <small className="muted">{draft.name.trim() || "Your filter"} caught it</small>
          </span>
          <span className="fw-glyph">
            <FilterGlyph icon={draft.icon} size={15} />
          </span>
        </span>
        <small className="muted">How its alerts look on the Live tab</small>
      </div>
      <label className="field">
        <span>Name</span>
        <input value={draft.name} maxLength={60} autoFocus onChange={(e) => set("name", e.target.value)} />
      </label>
      <div className="field">
        <span>Color</span>
        <div className="filter-style-pick" role="group" aria-label="Card color">
          <button
            type="button"
            className="none"
            aria-pressed={draft.color === null}
            onClick={() => set("color", null)}
          >
            Default
          </button>
          {FILTER_COLORS.map((c) => (
            <button
              type="button"
              key={c.hex}
              className="swatch"
              style={{ "--swatch": c.hex } as React.CSSProperties}
              title={c.label}
              aria-label={c.label}
              aria-pressed={draft.color === c.hex}
              onClick={() => set("color", c.hex)}
            />
          ))}
        </div>
      </div>
      <div className="field">
        <span>Icon</span>
        <div className="filter-style-pick" role="group" aria-label="Card icon">
          <button
            type="button"
            className="none"
            aria-pressed={draft.icon === null}
            onClick={() => set("icon", null)}
          >
            Default
          </button>
          {FILTER_ICONS.map((i) => (
            <button
              type="button"
              key={i.id}
              className="icon-choice"
              title={i.label}
              aria-label={i.label}
              aria-pressed={draft.icon === i.id}
              onClick={() => set("icon", i.id)}
            >
              <FilterGlyph icon={i.id} size={15} />
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

function MarketStep({ draft, set, config }: { draft: FilterInput; set: Setter; config: AppConfig | null }) {
  return (
    <section className="fw-section">
      <StepHead
        title="Market"
        text={`Where in the market to look. The scanner covers ${usd(config?.scanBandMin)}–${usd(config?.scanBandMax)}.`}
      />
      <div className="grid2">
        <label className="field">
          <span>Market cap from ($)</span>
          <input
            type="number"
            inputMode="decimal"
            min={config?.scanBandMin}
            step="any"
            value={Number.isFinite(draft.mcapMin) ? draft.mcapMin : ""}
            onChange={(e) => set("mcapMin", e.target.value === "" ? Number.NaN : Number(e.target.value))}
          />
        </label>
        <label className="field">
          <span>Market cap to ($)</span>
          <input
            type="number"
            inputMode="decimal"
            max={config?.scanBandMax}
            step="any"
            value={Number.isFinite(draft.mcapMax) ? draft.mcapMax : ""}
            onChange={(e) => set("mcapMax", e.target.value === "" ? Number.NaN : Number(e.target.value))}
          />
        </label>
      </div>
      <div className="field">
        <span>Launchpad</span>
        <div className="fw-chips" role="group" aria-label="Launchpads">
          {LAUNCHPAD_CHOICES.map((l) => {
            const on = draft.launchpads.includes(l.id);
            return (
              <button
                type="button"
                key={l.id}
                className="fw-chip"
                aria-pressed={on}
                onClick={() =>
                  set(
                    "launchpads",
                    on ? draft.launchpads.filter((x) => x !== l.id) : [...draft.launchpads, l.id],
                  )
                }
              >
                {l.label}
              </button>
            );
          })}
        </div>
        <small className="faint">None picked means coins from any of them.</small>
      </div>
      <div className="grid2">
        {AGE.fields.map((f) => (
          <NumberInput key={f.key} f={f} draft={draft} set={set} />
        ))}
      </div>
    </section>
  );
}

function SafetyStep({
  draft,
  set,
  onChange,
}: {
  draft: FilterInput;
  set: Setter;
  onChange: (d: FilterInput) => void;
}) {
  const level = safetyLevel(draft);
  const sliders = SAFETY.fields.filter((f) => (SAFETY_SLIDERS as readonly string[]).includes(f.key));
  const rest = SAFETY.fields.filter(
    (f) => !(SAFETY_SLIDERS as readonly string[]).includes(f.key) && (!f.retired || draft[f.key] != null),
  );
  const restSet = rest.filter((f) => draft[f.key] != null).length;
  const [more, setMore] = useState(false);
  const levels = [
    { id: "strict", title: "Strict", text: "Fewer alerts, cleanest holders" },
    { id: "standard", title: "Standard", text: "The safety screen's own limits" },
    { id: "custom", title: "Custom", text: "Set every line yourself" },
  ] as const;
  return (
    <section className="fw-section">
      <StepHead
        title="Safety"
        text="Screens out the setups that usually end in a rug. Pick a level, then fine-tune any line. Nothing can go looser than the platform's safety screen."
      />
      <div className="fw-levels" role="radiogroup" aria-label="Safety level">
        {levels.map((l) => (
          <button
            type="button"
            key={l.id}
            role="radio"
            aria-checked={level === l.id}
            className="fw-level"
            onClick={() => {
              if (l.id === "custom") setMore(true);
              else onChange(applySafetyLevel(draft, l.id));
            }}
          >
            <span className="fw-level-top">
              <strong>{l.title}</strong>
              {l.id === "standard" && <span className="fw-tag">Recommended</span>}
            </span>
            <span>{l.text}</span>
          </button>
        ))}
      </div>
      <div className="fw-sliders">
        {sliders.map((f) => (
          <SliderInput key={f.key} f={f} draft={draft} set={set} />
        ))}
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={draft.excludeCriticalRiskFlags}
          onChange={(e) => set("excludeCriticalRiskFlags", e.target.checked)}
        />
        Skip tokens with a critical RugCheck flag
      </label>
      <button
        type="button"
        className="fw-more"
        aria-expanded={more}
        aria-controls="fw-safety-more"
        onClick={() => setMore((m) => !m)}
      >
        <ChevronRightIcon size={14} /> {rest.length} more safety settings
        {restSet > 0 ? ` (${restSet} set)` : ""}
      </button>
      {/* Rendered only while open: .grid2's display beats the hidden attribute, which left the
        fold's fields showing while it read closed (user report 2026-12-08). */}
      {more && (
        <div id="fw-safety-more" className="grid2">
          {rest.map((f) => (
            <NumberInput key={f.key} f={f} draft={draft} set={set} />
          ))}
        </div>
      )}
    </section>
  );
}

function NarrativeStep({
  draft,
  set,
  config,
}: {
  draft: FilterInput;
  set: Setter;
  config: AppConfig | null;
}) {
  const [keywords, setKeywords] = useState(draft.narrativeKeywords.join(", "));
  const themes = config?.narrativeCategories ?? [];
  return (
    <section className="fw-section">
      <StepHead
        title="Narrative"
        text="What the coin is about. Everything here is optional; with nothing set, any narrative matches."
      />
      <label className="field">
        <span>Keywords (comma-separated, any match)</span>
        <input
          value={keywords}
          placeholder="e.g. ai, cat, trump"
          onChange={(e) => {
            setKeywords(e.target.value);
            set(
              "narrativeKeywords",
              e.target.value
                .split(",")
                .map((k) => k.trim())
                .filter(Boolean)
                .slice(0, 20),
            );
          }}
        />
      </label>
      <p className="muted small">
        The settings below use TokenSage&apos;s read of what each coin is about. They only match coins that
        have been read: a coin without a read yet is skipped, and the X-post and trend settings wait for the
        deep read.
      </p>
      {themes.length > 0 && (
        <div className="grid2">
          <ThemePicker
            title="Only these themes"
            themes={themes}
            chosen={draft.narrativeCategories}
            onChange={(v) => set("narrativeCategories", v)}
          />
          <ThemePicker
            title="Never these themes"
            themes={themes}
            chosen={draft.excludeNarrativeCategories}
            onChange={(v) => set("excludeNarrativeCategories", v)}
          />
        </div>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={draft.excludeCopycats}
          onChange={(e) => set("excludeCopycats", e.target.checked)}
        />
        Skip copycats and reused names
      </label>
      {/* Merged away (user decision 2026-10-15, notes/overlap-audit-2026-10-15/report.md): shown only
        on a filter that still has them on, so they can be cleared. */}
      {draft.excludeLateCopies && (
        <label className="check">
          <input
            type="checkbox"
            checked={draft.excludeLateCopies}
            onChange={(e) => set("excludeLateCopies", e.target.checked)}
          />
          Skip late copies (old: replaced by Skip copycats above; still applies until you untick it)
        </label>
      )}
      {draft.excludeNarrativeRedFlags && (
        <label className="check">
          <input
            type="checkbox"
            checked={draft.excludeNarrativeRedFlags}
            onChange={(e) => set("excludeNarrativeRedFlags", e.target.checked)}
          />
          Skip coins with a narrative red flag (old: its only flag no longer counts; untick to clear it)
        </label>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={draft.excludeUnrelatedX}
          onChange={(e) => set("excludeUnrelatedX", e.target.checked)}
        />
        Skip coins whose linked X post is unrelated (needs the deep read)
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={draft.requireTrendMatch}
          onChange={(e) => set("requireTrendMatch", e.target.checked)}
        />
        Only coins whose name is trending on Wikipedia or in the news (needs the deep read)
      </label>
    </section>
  );
}

function ReviewStep({
  draft,
  set,
  isNew,
  preview,
}: {
  draft: FilterInput;
  set: Setter;
  isNew: boolean;
  preview: PreviewState;
}) {
  const lines = Number.isFinite(draft.mcapMin) && Number.isFinite(draft.mcapMax) ? criteriaLines(draft) : [];
  const p = preview.data;
  return (
    <section className="fw-section">
      <StepHead title="Review" text="What this filter checks, in plain words. Anything not listed matches." />
      {p && (
        <div className="fw-backtest" aria-live="polite">
          <span className="eyebrow">Backtest · last {p.hours === 24 ? "24 hours" : "7 days"}</span>
          <div className="fw-backtest-grid">
            <Stat
              label="Coins caught"
              value={String(p.caught.tokens)}
              sub={`of ${p.market.tokens} in your range`}
            />
            <Stat
              label="Doubled"
              value={rate(p.caught.won2x, p.caught.graded)}
              sub={`market ${rate(p.market.won2x, p.market.graded)}`}
            />
            <Stat
              label="Hit 4x"
              value={rate(p.caught.won4x, p.caught.graded)}
              sub={`market ${rate(p.market.won4x, p.market.graded)}`}
            />
            <Stat
              label="Hit 10x"
              value={rate(p.caught.won10x, p.caught.tenXGraded)}
              sub={`market ${rate(p.market.won10x, p.market.tenXGraded)}`}
            />
          </div>
          <p className="muted small">
            A replay of the scanner&apos;s decision moments through these settings, each coin counted once, at
            the first moment it would have passed. {uncheckedText(p.unchecked)}
          </p>
        </div>
      )}
      <ul className="fw-review">
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <label className="check">
        <input type="checkbox" checked={draft.isActive} onChange={(e) => set("isActive", e.target.checked)} />
        On: alert me on what this filter catches (your other filters stay as they are)
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={draft.shareOnLeaderboard}
          onChange={(e) => set("shareOnLeaderboard", e.target.checked)}
        />
        Share on the filter leaderboard (shows the name and settings, never your wallet)
      </label>
      {!isNew && draft.shareOnLeaderboard && (
        <p className="muted small">
          Changing any setting starts a new version with a fresh leaderboard record. The current version keeps
          its record as its own entry on the board once it has enough graded alerts.
        </p>
      )}
    </section>
  );
}

function NumberInput({ f, draft, set }: { f: FieldSpec; draft: FilterInput; set: Setter }) {
  return (
    // htmlFor: a field with an info button inside its label still focuses its input.
    <label className="field" htmlFor={`fw-${f.key}`}>
      <span>
        {f.label}
        {f.unit ? ` (${f.unit})` : ""}
        {f.explainScore && <ScoreExplainer />}
      </span>
      <input
        id={`fw-${f.key}`}
        type="number"
        inputMode="decimal"
        step={f.step ?? "any"}
        min={f.min}
        max={f.max}
        placeholder="any"
        value={shownValue(f, draft[f.key]) ?? ""}
        onChange={(e) => {
          const v = e.target.value.trim() === "" ? null : Number(e.target.value);
          set(f.key, v === null || !f.scale ? v : v * f.scale);
        }}
      />
      <small className="faint">{f.hint}</small>
    </label>
  );
}

/**
 * A safety field as a slider from 0 to the screen's ceiling. A blank field already stops at the
 * ceiling (the screen cuts there), so the slider shows it there.
 */
function SliderInput({ f, draft, set }: { f: FieldSpec; draft: FilterInput; set: Setter }) {
  const max = f.max ?? 100;
  const shown = shownValue(f, draft[f.key]) ?? max;
  const unit = f.unit === "%" ? "%" : f.unit ? ` ${f.unit}` : "";
  return (
    <div className="fw-slider">
      <div className="fw-slider-top">
        <label htmlFor={`fw-${f.key}`}>{f.label}</label>
        <span className="num">
          {shown}
          {unit}
        </span>
      </div>
      <input
        id={`fw-${f.key}`}
        type="range"
        min={f.min ?? 0}
        max={max}
        step={f.step ?? 1}
        value={shown}
        aria-valuetext={`${shown}${unit}`}
        onChange={(e) => {
          const v = Number(e.target.value);
          set(f.key, f.scale ? v * f.scale : v);
        }}
      />
      {/* The longer hints run to five lines; two show, and the rest is on hover. */}
      <small className="faint fw-slider-hint" title={f.hint}>
        {f.hint}
      </small>
    </div>
  );
}

/** A list of theme checkboxes; a theme ticked here is a top-level TokenSage category id. */
function ThemePicker({
  title,
  themes,
  chosen,
  onChange,
}: {
  title: string;
  themes: { id: string; label: string }[];
  chosen: string[];
  onChange: (next: string[]) => void;
}) {
  const toggle = (id: string, on: boolean) =>
    onChange(on ? [...chosen.filter((c) => c !== id), id] : chosen.filter((c) => c !== id));
  return (
    <div className="field">
      <span>{title}</span>
      <div className="check-list">
        {themes.map((t) => (
          <label className="check small" key={t.id}>
            <input
              type="checkbox"
              checked={chosen.includes(t.id)}
              onChange={(e) => toggle(t.id, e.target.checked)}
            />
            {t.label}
          </label>
        ))}
      </div>
    </div>
  );
}

interface PreviewState {
  data: FilterPreview | null;
  loading: boolean;
  error: string | null;
}

/** How long the builder waits after an edit before asking for a new preview. */
const PREVIEW_DEBOUNCE_MS = 700;

/**
 * The draft's backtest (POST /filters/preview), asked again a moment after each edit. An answer to
 * an older draft is dropped; a draft that can't be saved yet asks nothing.
 */
function useFilterPreview(draft: FilterInput, hours: 24 | 168): PreviewState {
  const [state, setState] = useState<PreviewState>({ data: null, loading: false, error: null });
  const seq = useRef(0);
  const key = draftProblem(draft) ? null : JSON.stringify(previewCriteria(draft));
  useEffect(() => {
    const n = ++seq.current;
    if (key === null) {
      // An answer still in flight was for a draft that no longer stands: drop it, and the last one.
      setState({ data: null, loading: false, error: null });
      return;
    }
    setState((s) => ({ ...s, loading: true }));
    const timer = window.setTimeout(() => {
      post<FilterPreview>("/filters/preview", { hours, criteria: JSON.parse(key) as unknown })
        .then((data) => {
          if (n === seq.current) setState({ data, loading: false, error: null });
        })
        .catch((e: unknown) => {
          if (n === seq.current)
            setState((s) => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) }));
        });
    }, PREVIEW_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [key, hours]);
  return state;
}

function rate(won: number, of: number): string {
  return of > 0 ? pct((won / of) * 100) : "–";
}

function PreviewLine({
  preview,
  hours,
  onHours,
}: {
  preview: PreviewState;
  hours: 24 | 168;
  onHours: (h: 24 | 168) => void;
}) {
  const p = preview.data;
  return (
    <p className={`fw-preview small${preview.loading ? " loading" : ""}`} aria-live="polite">
      <span className="fw-preview-dot" aria-hidden="true" />
      {p ? (
        <span>
          Last {p.hours === 24 ? "24h" : "7 days"} this filter would have caught{" "}
          <strong className="num">{p.caught.tokens}</strong> coins
          {p.caught.graded > 0 && (
            <>
              , <strong className="num">{rate(p.caught.won2x, p.caught.graded)}</strong> doubled (market{" "}
              {rate(p.market.won2x, p.market.graded)})
            </>
          )}
        </span>
      ) : preview.error ? (
        <span>Couldn&apos;t run the preview: {preview.error}</span>
      ) : (
        <span>Working out what this filter would have caught…</span>
      )}
      <select
        aria-label="Preview window"
        value={hours}
        onChange={(e) => onHours(Number(e.target.value) as 24 | 168)}
      >
        <option value={24}>24h</option>
        <option value={168}>7d</option>
      </select>
    </p>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="fw-stat">
      <span className="fw-stat-label">{label}</span>
      <strong className="num">{value}</strong>
      <span className="faint small">{sub}</span>
    </div>
  );
}
