import { useEffect, useState } from "react";
import { put } from "../api";
import { usePolling } from "../hooks";
import { pct, shortAddress, usd } from "../format";
import { ageText, launchpadName, type NewPairRow } from "../newPairs";
import { Kpi, Load, Panel, Table, Tag, n, when } from "./adminShared";

/** Mirrors core newPairs/settings.ts NewPairSettingsValue. */
interface NewPairSettings {
  minMcap: number;
  minLiquidity: number;
  shortlistSize: number;
  dailyCredits: number;
  maxDailyCredits: number;
  blockedNames: string[];
}

/** Mirrors apps/api routes/newPairs.ts GET /admin/new-pairs (core buildNewPairPreview). */
interface NewPairPreview {
  enabled: boolean;
  counts: Partial<
    Record<"waiting" | "belowFloor" | "active" | "hidden" | "rugged" | "unlisted" | "holdersChecked", number>
  > & {
    scoredAt?: string | null;
  };
  creditDays: { day: string; total: number; sources: Record<string, number> }[];
  detectors: {
    id: string;
    lastRunAt: string | null;
    lastOkAt: string | null;
    lastSource: string | null;
    lastError: string | null;
    found: number;
    missRate: number | null;
    caughtUpAt: string | null;
  }[];
  tokens: (NewPairRow & { hidden: boolean; unlistedReason: string | null })[];
}

const REASONS: Readonly<Record<string, string>> = {
  authority_enabled: "mint or freeze authority",
  blocked_name: "blocked name",
  jupiter_suspicious: "Jupiter: suspicious",
  concentrated: "top 10 hold 40%+",
  fake_holders: "fake holder book",
};

/** One name a line, as the blocklist textarea holds it. */
export function namesFromText(text: string): string[] {
  return text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Admin > New Pairs: the pipeline, its settings and blocklist, and hiding one token. */
export function NewPairsAdmin() {
  const q = usePolling<NewPairPreview>("/admin/new-pairs", 60_000);
  return (
    <>
      <Load q={q}>
        {(d) => (
          <>
            {!d.enabled && (
              <p className="error small">
                New Pairs is off: set NEWPAIRS_ENABLED to "true" on trenchscanner-api and trenchscanner-worker
                to start the jobs and show it on Utilities.
              </p>
            )}
            <div className="kpis">
              <Kpi
                label="Listed candidates"
                value={n(d.counts.active)}
                sub={`${n(d.counts.holdersChecked)} with a holder check`}
              />
              <Kpi label="Cut by safety" value={n(d.counts.unlisted)} sub={`${n(d.counts.rugged)} rugged`} />
              <Kpi
                label="Below the floors"
                value={n(d.counts.belowFloor)}
                sub={`${n(d.counts.waiting)} waiting for a first read`}
              />
              <Kpi label="Helius credits today" value={n(d.creditDays[0]?.total ?? 0)} />
            </div>
            <Panel title="Detectors" note="Graduations read off each launchpad's migration accounts.">
              <Table
                head={["Launchpad", "Last run", "Last OK", "Source", "Found", "Missed", "Error"]}
                rows={d.detectors.map((x) => [
                  launchpadName(x.id),
                  when(x.lastRunAt),
                  when(x.lastOkAt),
                  x.lastSource ?? "–",
                  n(x.found),
                  x.missRate != null ? pct(x.missRate * 100, 1) : "–",
                  x.lastError ? <Tag tone="bad">{x.lastError}</Tag> : "",
                ])}
              />
            </Panel>
            <Panel title="Top of the pipeline" note="Every active token, cut or not, best score first.">
              <Table
                head={["#", "Token", "Age", "Market cap", "Top 10", "Score", "Status", ""]}
                rows={d.tokens.slice(0, 100).map((t) => [
                  t.rank ?? "",
                  <span key="t" title={t.mint}>
                    {t.symbol || t.name || shortAddress(t.mint)}
                  </span>,
                  ageText(t.graduatedAt),
                  usd(t.marketCap),
                  pct(t.top10Pct, 1),
                  t.score != null ? Math.round(t.score) : "–",
                  t.hidden ? (
                    <Tag tone="muted">hidden</Tag>
                  ) : t.unlistedReason ? (
                    <Tag tone="warn">{REASONS[t.unlistedReason] ?? t.unlistedReason}</Tag>
                  ) : t.rugged ? (
                    <Tag tone="bad">rugged</Tag>
                  ) : (
                    <Tag tone="ok">listed</Tag>
                  ),
                  <HideButton key="h" mint={t.mint} hidden={t.hidden} onDone={q.reload} />,
                ])}
              />
            </Panel>
          </>
        )}
      </Load>
      <SettingsForm onSaved={q.reload} />
    </>
  );
}

function HideButton({ mint, hidden, onDone }: { mint: string; hidden: boolean; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="button small"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        put(`/admin/new-pairs/${mint}/hidden`, { hidden: !hidden })
          .then(onDone)
          .catch((e: unknown) => window.alert(errorText(e)))
          .finally(() => setBusy(false));
      }}
    >
      {hidden ? "Show" : "Hide"}
    </button>
  );
}

function SettingsForm({ onSaved }: { onSaved: () => void }) {
  const q = usePolling<NewPairSettings>("/admin/new-pairs/settings", 300_000);
  const [form, setForm] = useState<{
    minMcap: string;
    minLiquidity: string;
    shortlistSize: string;
    dailyCredits: string;
    names: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  useEffect(() => {
    if (q.data && !form)
      setForm({
        minMcap: String(q.data.minMcap),
        minLiquidity: String(q.data.minLiquidity),
        shortlistSize: String(q.data.shortlistSize),
        dailyCredits: String(q.data.dailyCredits),
        names: q.data.blockedNames.join("\n"),
      });
  }, [q.data, form]);

  const save = async () => {
    if (!form) return;
    setBusy(true);
    setResult(null);
    try {
      const saved = await put<NewPairSettings & { applied: { blocked: number; released: number } }>(
        "/admin/new-pairs/settings",
        {
          minMcap: Number(form.minMcap),
          minLiquidity: Number(form.minLiquidity),
          shortlistSize: Number(form.shortlistSize),
          dailyCredits: Number(form.dailyCredits),
          blockedNames: namesFromText(form.names),
        },
      );
      setResult(
        `Saved. ${saved.applied.blocked} token(s) cut by name now, ${saved.applied.released} released.`,
      );
      setForm(null);
      q.reload();
      onSaved();
    } catch (e) {
      setResult(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const field = (key: "minMcap" | "minLiquidity" | "shortlistSize" | "dailyCredits", label: string) => (
    <label className="field">
      <span>{label}</span>
      <input
        inputMode="numeric"
        value={form?.[key] ?? ""}
        onChange={(e) => form && setForm({ ...form, [key]: e.target.value })}
      />
    </label>
  );

  return (
    <Panel
      title="Settings"
      note={
        q.data
          ? `Helius credits a day can go up to ${n(q.data.maxDailyCredits)} (NEWPAIRS_HELIUS_DAILY_CREDITS).`
          : undefined
      }
    >
      {!form ? (
        <p className="muted small">Loading…</p>
      ) : (
        <div className="stack">
          <div className="util-grid">
            {field("minMcap", "Minimum market cap ($)")}
            {field("minLiquidity", "Minimum liquidity ($)")}
            {field("shortlistSize", "Holder-check shortlist")}
            {field("dailyCredits", "Helius credits a day")}
          </div>
          <label className="field">
            <span>Blocked names, one a line (whole name, any case)</span>
            <textarea
              rows={8}
              value={form.names}
              onChange={(e) => setForm({ ...form, names: e.target.value })}
            />
          </label>
          <div>
            <button type="button" className="button primary" disabled={busy} onClick={() => void save()}>
              Save
            </button>{" "}
            {result && <span className="small">{result}</span>}
          </div>
        </div>
      )}
    </Panel>
  );
}
