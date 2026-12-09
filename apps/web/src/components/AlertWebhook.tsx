import { useCallback, useEffect, useState } from "react";
import { api, del, post, put } from "../api";
import { useSettings } from "../alerts";
import { ago } from "../format";
import { useNow } from "../hooks";
import { CopyIcon } from "./Icons";

/**
 * Settings: the subscriber's own alert webhook (Agentic Trading phase 3, 2026-12-09), the push side
 * of the MCP server: each call from the default feed's models POSTed, signed, the moment it fires.
 * Paid access only (the API checks, and pauses it when the subscription lapses). The signing secret
 * is shown once, when made and on rotation.
 */

interface UserWebhook {
  url: string;
  models: string[];
  enabled: boolean;
  pausedReason: string | null;
  consecutiveFailures: number;
  lastDeliveryAt: string | null;
}

interface Delivery {
  id: string;
  event: string;
  status: string;
  attempts: number;
  lastStatus: number | null;
  lastError: string | null;
  createdAt: string;
}

const PAUSED: Record<string, string> = {
  failing: "Paused after too many failed sends in a row. Fix the receiver, then turn it back on.",
  gone: "Paused: your receiver answered 410 Gone. Turn it back on to resume.",
  no_access: "Paused: webhooks need a paid subscription. Renew, then turn it back on.",
};

export function AlertWebhookPanel() {
  const now = useNow(60_000);
  const settings = useSettings();
  const level = settings?.account.access.level ?? null;
  const blocked = level === "free_access" || level === "none";
  const [hook, setHook] = useState<UserWebhook | null | undefined>(undefined);
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      const body = await api<{ webhook: UserWebhook | null }>("/settings/webhook");
      setHook(body.webhook);
      setUrl((current) => current || body.webhook?.url || "");
      if (body.webhook) {
        const d = await api<{ deliveries: Delivery[] }>("/settings/webhook/deliveries?limit=10");
        setDeliveries(d.deliveries);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    work()
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  const save = (enabled?: boolean) =>
    run(async () => {
      const body = await put<{ webhook: UserWebhook; secret?: string }>("/settings/webhook", {
        url: url.trim(),
        ...(enabled !== undefined ? { enabled } : {}),
      });
      setHook(body.webhook);
      if (body.secret) {
        setSecret(body.secret);
        setCopied(false);
      }
      setNote("Saved.");
    });

  const test = () =>
    run(async () => {
      await post("/settings/webhook/test");
      setNote("Test ping queued. It is sent within a few seconds.");
      setTimeout(() => void load(), 15_000);
    });

  const rotate = () =>
    run(async () => {
      const body = await post<{ secret: string }>("/settings/webhook/rotate-secret");
      setSecret(body.secret);
      setCopied(false);
    });

  const remove = () =>
    run(async () => {
      await del("/settings/webhook");
      setHook(null);
      setUrl("");
      setSecret(null);
      setDeliveries([]);
    });

  const copySecret = () => {
    if (!secret) return;
    void navigator.clipboard.writeText(secret).then(
      () => setCopied(true),
      () => setError("Select the secret and copy it."),
    );
  };

  return (
    <section className="panel" id="alert-webhook">
      <header className="section-head">
        <div>
          <span className="eyebrow">Model Alert API</span>
          <h2>Webhook</h2>
        </div>
      </header>
      <p className="small muted">
        We POST each new call from the default feed&apos;s models to your https address the moment it fires,
        for an agent that can&apos;t hold the websocket open. Each body is signed:{" "}
        <code className="num">X-TrenchScanner-Signature: t=&lt;unix seconds&gt;,v1=&lt;HMAC-SHA256&gt;</code>{" "}
        over <code className="num">&lt;t&gt;.&lt;body&gt;</code> with your secret. Refuse a signature older
        than 5 minutes. Failed sends are retried for about 9 minutes. The <a href="#agentkit">Agent Kit</a>{" "}
        has the rest.
      </p>
      {blocked && (
        <p className="small">Webhooks need a paid subscription, an admin wallet, or a whitelist entry.</p>
      )}
      {hook === undefined && !error && <p className="small muted">Loading…</p>}
      {hook !== undefined && (
        <>
          <p className="row">
            <input
              type="url"
              inputMode="url"
              placeholder="https://your-agent.example.com/trenchscanner"
              aria-label="Webhook address"
              value={url}
              maxLength={2048}
              onChange={(e) => setUrl(e.target.value)}
              disabled={busy || (blocked && !hook)}
            />{" "}
            <button
              type="button"
              className="primary"
              disabled={busy || !url.trim() || (blocked && !hook)}
              onClick={() => save()}
            >
              {hook ? "Save" : "Create"}
            </button>
          </p>
          {hook && (
            <>
              <p className="small">
                {hook.enabled ? "On" : (PAUSED[hook.pausedReason ?? ""] ?? "Off.")}
                {hook.lastDeliveryAt ? ` Last delivered ${ago(hook.lastDeliveryAt, now)}.` : ""}
              </p>
              <p>
                {hook.enabled ? (
                  <button type="button" className="small" disabled={busy} onClick={() => save(false)}>
                    Turn off
                  </button>
                ) : (
                  <button
                    type="button"
                    className="small"
                    disabled={busy || blocked}
                    onClick={() => save(true)}
                  >
                    Turn on
                  </button>
                )}{" "}
                <button type="button" className="small" disabled={busy || !hook.enabled} onClick={test}>
                  Send a test
                </button>{" "}
                <button type="button" className="small" disabled={busy} onClick={rotate}>
                  New secret
                </button>{" "}
                <button type="button" className="ghost small danger" disabled={busy} onClick={remove}>
                  Delete
                </button>
              </p>
            </>
          )}
        </>
      )}
      {secret && (
        <div>
          <p className="small">Copy this signing secret now. It is not shown again.</p>
          <code className="mak-secret num">{secret}</code>
          <p>
            <button type="button" className="small" onClick={copySecret}>
              <CopyIcon size={13} /> {copied ? "Copied" : "Copy secret"}
            </button>
          </p>
        </div>
      )}
      {deliveries.length > 0 && (
        <div className="mak-list">
          {deliveries.map((d) => (
            <div key={d.id} className="mak-key small">
              <span>
                {d.event === "ping" ? "Test" : "Alert"} {ago(d.createdAt, now)}
              </span>
              <span className={d.status === "failed" ? "tone-loss" : d.status === "delivered" ? "" : "muted"}>
                {d.status}
                {d.lastStatus ? ` (${d.lastStatus})` : d.lastError ? ` (${d.lastError.slice(0, 60)})` : ""}
                {d.attempts > 1 ? `, ${d.attempts} tries` : ""}
              </span>
            </div>
          ))}
        </div>
      )}
      {note && <p className="small muted">{note}</p>}
      {error && <p className="error small">{error}</p>}
    </section>
  );
}
