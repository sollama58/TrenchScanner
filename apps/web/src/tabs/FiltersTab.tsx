import { useRef, useState } from "react";
import { FeedStatsButton } from "../components/FeedStatsButton";
import {
  del,
  patch,
  post,
  ApiError,
  type AppConfig,
  type Filter,
  type FilterInput,
  type Leaderboard,
} from "../api";
import { usePolling } from "../hooks";
import { useWinTarget, winRuleLong } from "../winTarget";
import { invalidate } from "../cache";
import { pct, usd } from "../format";
import { SAFETY_CEILINGS } from "../filterFields";
import { MIN_GRADED_TO_RANK, rankFilters } from "../filterWizard";
import { useSettings } from "../alerts";
import { BellIcon, CopyIcon, EditIcon, PlusIcon, SlidersIcon, TrashIcon } from "../components/Icons";
import { TopFiltersPick } from "../components/TopFilters";
import { AlertsPanel } from "../components/AlertDeliveryPanels";
import { TelegramPanel } from "../components/TelegramPanel";
import { FilterGlyph } from "../components/FilterBadge";
import { filterCardStyle } from "../filterStyle";
import { FilterWizard } from "./FilterWizard";
import { onScale, rateScalePct, SHOWN_GOAL_2X_PCT } from "../shownGoals";

/** Mirrors MAX_FILTERS_PER_USER in apps/api/src/routes/filters.ts. */
const MAX_FILTERS = 10;

// The starting values every new filter opens with. Below the platform's MCAP_FILTER_MIN on purpose:
// the API accepts anything inside the padded scan band (scanBand), which reaches down to $2.5k.
const DEFAULT_FILTER_MCAP_MIN = 8_000;

function blankFilter(config: AppConfig | null, count: number): FilterInput {
  return {
    name: `Filter ${count + 1}`,
    mcapMin: Math.max(DEFAULT_FILTER_MCAP_MIN, config?.scanBandMin ?? 0),
    mcapMax: config?.mcapFilterMax ?? 1_000_000,
    minVolumeMcapRatio: null,
    minHolderGrowthPct: null,
    // The screen's own fields open on its ceilings (user ask 2026-10-18).
    maxTop10HolderPct: SAFETY_CEILINGS.maxTop10HolderPct,
    maxLargestHolderPct: SAFETY_CEILINGS.maxLargestHolderPct,
    maxDevWalletPct: null,
    maxRiskScore: null,
    excludeCriticalRiskFlags: true,
    minTokenAgeMinutes: 0.5,
    maxTokenAgeMinutes: null,
    narrativeKeywords: [],
    minScore: null,
    maxFreshTop10WalletPct: SAFETY_CEILINGS.maxFreshTop10WalletPct,
    maxEmptyTop10WalletPct: SAFETY_CEILINGS.maxEmptyTop10WalletPct,
    maxSniperTop10WalletPct: null,
    maxSniperTopHolderCount: SAFETY_CEILINGS.maxSniperTopHolderCount,
    maxBlockZeroHeldPct: SAFETY_CEILINGS.maxBlockZeroHeldPct,
    maxLinkedWalletPct: null,
    maxLinkedWalletCount: null,
    maxFlaggedBuySol: null,
    minCexFundedCount: null,
    maxCexFundedCount: SAFETY_CEILINGS.maxCexFundedCount,
    maxSameTimeFundedPct: null,
    maxSameTimeFundedCount: null,
    maxLinkedCreatorPct: null,
    maxKolBundledPct: null,
    maxBundledSupplyPct: SAFETY_CEILINGS.maxBundledSupplyPct,
    maxTransferredSupplyPct: null,
    minLiveHolderCount: null,
    minFirstBuyersHolding: null,
    maxFirstBuyersHolding: null,
    launchpads: [],
    narrativeCategories: [],
    excludeNarrativeCategories: [],
    excludeCopycats: false,
    excludeNarrativeRedFlags: false,
    excludeUnrelatedX: false,
    requireTrendMatch: false,
    excludeLateCopies: false,
    color: null,
    icon: null,
    isActive: true,
    shareOnLeaderboard: false,
  };
}

function toInput(f: Filter): FilterInput {
  const { id: _id, createdAt: _c, criteriaChangedAt: _cc, trackRecord: _t, ...rest } = f;
  return {
    ...rest,
    narrativeKeywords: rest.narrativeKeywords ?? [],
    // Absent from filters saved by older API builds.
    launchpads: rest.launchpads ?? [],
    narrativeCategories: rest.narrativeCategories ?? [],
    excludeNarrativeCategories: rest.excludeNarrativeCategories ?? [],
    excludeCopycats: rest.excludeCopycats ?? false,
    excludeNarrativeRedFlags: rest.excludeNarrativeRedFlags ?? false,
    excludeUnrelatedX: rest.excludeUnrelatedX ?? false,
    requireTrendMatch: rest.requireTrendMatch ?? false,
    excludeLateCopies: rest.excludeLateCopies ?? false,
    color: rest.color ?? null,
    icon: rest.icon ?? null,
  };
}

/**
 * The Filters tab (design A, chosen 2026-12-08), in the spirit of the Models tab: a hero naming
 * your best filter, your filters ranked as a leaderboard (switch, rates against the goal, edit,
 * duplicate, delete), then Top filters and how your alerts reach you. Creating and editing a
 * filter happen in a step-by-step modal (FilterWizard).
 */
export function FiltersTab() {
  // The leaderboard's window: the API reads each filter's record over 1, 7 or 30 days.
  const [days, setDays] = useState<1 | 7 | 30>(30);
  const filters = usePolling<Filter[]>(days === 30 ? "/filters" : `/filters?days=${days}`, 120_000);
  const windowText = days === 1 ? "24 hours" : `${days} days`;
  const config = usePolling<AppConfig>("/config", 600_000);
  const settings = useSettings();
  const win = useWinTarget();
  // The models' board over the same window: its filtered-market rate is what "vs market" divides by.
  const board = usePolling<Leaderboard>(`/curated/models?days=${days}`, 120_000);
  // `opened` tells apart two editors for the same filter (or two new ones), so opening again starts
  // the form over instead of keeping the last one's keyword text.
  const [editing, setEditing] = useState<{ id: string | null; draft: FilterInput; opened: number } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // A failed save, shown in the modal: the list's notice sits behind it.
  const [saveError, setSaveError] = useState<{ opened: number; text: string | null } | null>(null);
  const lastError = useRef<string | null>(null);

  const list = filters.data ?? [];
  const full = list.length >= MAX_FILTERS;
  const rows = rankFilters(list, MIN_GRADED_TO_RANK);
  const lb = board.data;
  // The 2x goal readers see and its bar's scale (shownGoals.ts), not the backend's scoring target.
  const goal2x = SHOWN_GOAL_2X_PCT;
  const scale2x = rateScalePct("2x", ...rows.map((r) => r.rates.rate2x));
  // The filters' record counts wins on the rule the pages report: compare it with the market on the same rule.
  const market2x = (lb?.reported?.baseline ?? lb?.baseline)?.hitRate2xPct ?? null;
  const best = rows[0]?.rank === 1 ? rows[0] : null;
  const onCount = list.filter((f) => f.isActive).length;

  const run = async (action: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setMessage(null);
    lastError.current = null;
    try {
      await action();
      if (done) setMessage(done);
      filters.reload();
      // "Only alerts both caught" counts switched-on filters alone (the feed, its stats and the
      // feed catch), and a deleted filter takes its alerts with it: the cached answers are stale.
      invalidate("/matches");
      // Every window's list (/filters, /filters?days=…): Scope and Customize read the plain one.
      invalidate("/filters");
      invalidate("/curated/models");
      return true;
    } catch (e) {
      lastError.current = e instanceof ApiError || e instanceof Error ? e.message : String(e);
      setMessage(lastError.current);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!editing) return;
    setSaveError(null);
    const ok = await run(
      () => (editing.id ? patch(`/filters/${editing.id}`, editing.draft) : post("/filters", editing.draft)),
      editing.id ? "Filter saved." : "Filter created.",
    );
    if (ok) setEditing(null);
    else setSaveError({ opened: editing.opened, text: lastError.current });
  };

  const openNew = () =>
    setEditing({ id: null, draft: blankFilter(config.data, list.length), opened: Date.now() });

  return (
    <div className="stack">
      <section className="panel hero fl-hero">
        <div className="hero-top">
          <div>
            <span className="eyebrow">
              <SlidersIcon size={13} /> Your filters at a glance
            </span>
            <h2 className="hero-title">
              {best ? (
                <>
                  <span className="grad">{best.filter.name}</span> is your best filter right now
                </>
              ) : list.length === 0 && filters.data ? (
                <>Build your first filter</>
              ) : (
                <>Your filters are still warming up</>
              )}
            </h2>
            <p className="muted">
              {best && best.rates.rate2x !== null && (
                <>
                  {pct(best.rates.rate2x)} of its alerts doubled over the last {windowText}
                  {market2x ? `, ${lift(best.rates.rate2x, market2x)} the filtered market` : ""}.{" "}
                </>
              )}
              You have{" "}
              <strong>
                {onCount} of {list.length} filters on
              </strong>{" "}
              and {MAX_FILTERS - list.length} of {MAX_FILTERS} slots free. Each filter is graded like the
              models: {winRuleLong(win)}, aiming for {goal2x}%.
            </p>
          </div>
          <div className="hero-actions">
            <FeedStatsButton />
            <button
              className="primary"
              disabled={full || busy}
              title={full ? "Delete a filter to add another" : undefined}
              onClick={openNew}
            >
              <PlusIcon size={15} /> New filter
            </button>
          </div>
        </div>
      </section>

      <section className="panel">
        <header className="section-head">
          <div>
            <span className="eyebrow">Leaderboard</span>
            <h3>Which of your filters alerts best, last {windowText}</h3>
            <p className="muted small">
              Ranked by 2x rate once a filter has {MIN_GRADED_TO_RANK} graded alerts. The tick on each bar is
              the {goal2x}% goal. Its 4x and 10x rates are 4x within 30 minutes and 10x within an hour of the
              alert price, before a 50% drop. Switch a filter off to pause it without losing its settings.
            </p>
          </div>
          <div className="fl-window" role="group" aria-label="Window">
            {([1, 7, 30] as const).map((d) => (
              <button type="button" key={d} aria-pressed={days === d} onClick={() => setDays(d)}>
                {d === 1 ? "24h" : `${d}d`}
              </button>
            ))}
          </div>
        </header>
        {message && <p className="notice">{message}</p>}
        {filters.error && !filters.data && (
          <p className="error">Couldn't load filters: {filters.error.message}</p>
        )}
        {list.length === 0 && filters.data ? (
          <div className="empty-state">
            <SlidersIcon size={28} />
            <p>No filters yet. A filter is your own screen over everything the scanner sees.</p>
            <button className="primary" onClick={openNew} disabled={busy}>
              <PlusIcon size={15} /> New filter
            </button>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="leaderboard fl-table">
              <thead>
                <tr>
                  <th className="r">#</th>
                  <th>On</th>
                  <th>Filter</th>
                  <th className="r" title={`Alerts whose verdict is in, last ${windowText}`}>
                    Graded
                  </th>
                  <th>Doubled</th>
                  <th className="r">Hit 4x</th>
                  <th className="r">Hit 10x</th>
                  <th
                    className="r"
                    title={`Its 2x rate over the filtered market's 2x rate over the last ${windowText}: 2.0x means its alerts doubled twice as often as a random pick`}
                  >
                    vs market
                  </th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ filter: f, rates, rank }) => (
                  <tr
                    key={f.id}
                    className={f.isActive ? undefined : "fl-off"}
                    style={filterCardStyle(f.color) as React.CSSProperties}
                  >
                    <td className="r num lb-rank">{rank ?? "–"}</td>
                    <td>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={f.isActive}
                        aria-label={`Alerts from ${f.name}`}
                        title={
                          f.isActive
                            ? "On: alerting. Switch off to pause it."
                            : "Off: paused. Switch on to alert."
                        }
                        className={`switch${f.isActive ? " on" : ""}`}
                        disabled={busy}
                        onClick={() => {
                          const on = !f.isActive;
                          void run(
                            () => patch(`/filters/${f.id}`, { isActive: on }),
                            on ? `“${f.name}” is on.` : `“${f.name}” is off. Its settings are kept.`,
                          ).then((ok) => {
                            // An open editor saves its whole draft, isActive included: keep it in step
                            // so saving doesn't undo the switch just made here.
                            if (ok)
                              setEditing((e) =>
                                e?.id === f.id ? { ...e, draft: { ...e.draft, isActive: on } } : e,
                              );
                          });
                        }}
                      >
                        <span className="switch-track">
                          <span className="switch-thumb" />
                        </span>
                      </button>
                    </td>
                    <td>
                      <div className="fl-name">
                        <span className={`fl-glyph${f.color ? " tinted" : ""}`} aria-hidden="true">
                          <FilterGlyph icon={f.icon} size={16} />
                        </span>
                        <div>
                          <div className="row gap-xs wrap">
                            <strong>{f.name}</strong>
                            {!f.isActive && <span className="pill">Off</span>}
                            {f.shareOnLeaderboard && <span className="pill">Shared</span>}
                          </div>
                          <small className="muted">
                            {usd(f.mcapMin)}–{usd(f.mcapMax)}
                            {f.narrativeKeywords.length > 0 &&
                              ` · ${f.narrativeKeywords.slice(0, 3).join(", ")}`}
                          </small>
                        </div>
                      </div>
                    </td>
                    <td className="r num">{rates.graded}</td>
                    <td>
                      {rates.rate2x === null ? (
                        <small className="muted">no graded alerts yet</small>
                      ) : (
                        <div className="fl-bar" title={`Goal ${goal2x}%`}>
                          <span className="num">{pct(rates.rate2x)}</span>
                          <span className="fl-track">
                            <span
                              className="fl-fill"
                              style={{ width: `${onScale(rates.rate2x, scale2x)}%` }}
                            />
                            <span className="fl-goal" style={{ left: `${onScale(goal2x, scale2x)}%` }} />
                          </span>
                        </div>
                      )}
                    </td>
                    <td className="r num">{rates.rate4x === null ? "–" : pct(rates.rate4x)}</td>
                    <td className="r num">{rates.rate10x === null ? "–" : pct(rates.rate10x)}</td>
                    <td className="r num fl-lift">
                      {rates.rate2x !== null && market2x ? lift(rates.rate2x, market2x) : "–"}
                    </td>
                    <td>
                      <div className="row gap-xs end">
                        <button
                          className="icon-btn"
                          title="Edit"
                          aria-label={`Edit ${f.name}`}
                          onClick={() => setEditing({ id: f.id, draft: toInput(f), opened: Date.now() })}
                          disabled={busy}
                        >
                          <EditIcon size={15} />
                        </button>
                        <button
                          className="icon-btn"
                          title={full ? "Delete a filter to add another" : "Duplicate"}
                          aria-label={`Duplicate ${f.name}`}
                          disabled={busy || full}
                          onClick={() =>
                            void run(
                              () =>
                                post("/filters", {
                                  ...toInput(f),
                                  name: `${f.name} copy`.slice(0, 60),
                                  isActive: false,
                                  shareOnLeaderboard: false,
                                }),
                              `Copied “${f.name}”. The copy is off until you switch it on.`,
                            )
                          }
                        >
                          <CopyIcon size={15} />
                        </button>
                        <button
                          className="icon-btn danger"
                          title="Delete"
                          aria-label={`Delete ${f.name}`}
                          disabled={busy}
                          onClick={() => {
                            if (!window.confirm(`Delete “${f.name}”?`)) return;
                            void run(() => del(`/filters/${f.id}`), "Filter deleted.").then((ok) => {
                              // The editor can't save a filter that no longer exists.
                              if (ok) setEditing((e) => (e?.id === f.id ? null : e));
                            });
                          }}
                        >
                          <TrashIcon size={15} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {rows.some((r) => r.rank === null && r.rates.graded > 0) && (
          <p className="muted small fl-foot">
            A filter ranks once it has {MIN_GRADED_TO_RANK} graded alerts; until then it sits at the bottom.
          </p>
        )}
      </section>

      <section className="panel fl-top">
        <TopFiltersPick onCopied={filters.reload} />
      </section>

      <section className="alerts-band" aria-labelledby="alerts-band-title">
        <header className="section-head band-head">
          <div>
            <span className="eyebrow">
              <BellIcon size={13} /> Alerts
            </span>
            <h2 id="alerts-band-title">How your alerts reach you</h2>
            <p className="muted">
              The filters you have on and the models you pick on the Models tab decide what alerts you; this
              is where they go. Everything here is saved to your wallet.
            </p>
          </div>
        </header>
        <div className="delivery-grid">
          <TelegramPanel board={board.data} />
          <AlertsPanel prefs={settings?.alerts ?? null} />
        </div>
      </section>

      {editing && (
        <FilterWizard
          key={`${editing.id ?? "new"}:${editing.opened}`}
          draft={editing.draft}
          isNew={editing.id === null}
          config={config.data}
          busy={busy}
          onChange={(draft) => setEditing({ ...editing, draft })}
          onClose={() => setEditing(null)}
          onSave={() => void save()}
          saveError={saveError?.opened === editing.opened ? saveError.text : null}
        />
      )}
    </div>
  );
}

/** A rate over the market's, as "2.3x". */
function lift(rate: number, market: number): string {
  return `${(rate / market).toFixed(1)}x`;
}
