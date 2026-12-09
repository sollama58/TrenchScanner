import { useCallback, useEffect, useState } from "react";
import { API_URL, api, del, type ConnectedApp } from "../api";
import { ago } from "../format";
import { useNow } from "../hooks";

/**
 * Settings: the AI apps connected to this account's MCP server through OAuth (Agentic Trading,
 * 2026-12-09), each with Disconnect, which withdraws its tokens at once. Apps that use an API key
 * instead are under API keys.
 */
export function ConnectedAppsPanel() {
  const now = useNow(60_000);
  const [apps, setApps] = useState<ConnectedApp[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const body = await api<{ apps: ConnectedApp[] }>("/settings/connected-apps");
      setApps(body.apps);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const disconnect = (id: string) => {
    setBusy(id);
    setError(null);
    del<{ id: string }>(`/settings/connected-apps/${id}`)
      .then(() => setApps((current) => current?.filter((app) => app.id !== id) ?? null))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(null));
  };

  return (
    <section className="panel" id="connected-apps">
      <header className="section-head">
        <div>
          <span className="eyebrow">MCP server</span>
          <h2>Connected apps</h2>
        </div>
      </header>
      <p className="small muted">
        Add TrenchScanner to claude.ai, ChatGPT or any MCP client as a custom connector at{" "}
        <code className="num">{`${API_URL}/mcp`}</code>. The app sends you here to sign in and approve it.
        Connected apps can read alerts and coin data. They can&apos;t trade or change anything. The{" "}
        <a href="#agentkit">Agent Kit</a> has setup steps for each app, project instructions and prompts.
      </p>
      {error && <p className="error small">{error}</p>}
      {apps === null ? (
        !error && <p className="small muted">Loading apps…</p>
      ) : apps.length === 0 ? (
        <p className="small muted">No apps connected.</p>
      ) : (
        <div className="mak-list">
          {apps.map((app) => (
            <div key={app.id} className="mak-key">
              <span>
                <strong>{app.name}</strong>
                <span className="small muted">
                  {" "}
                  connected {ago(app.connectedAt, now)}
                  {app.lastUsedAt ? `, last used ${ago(app.lastUsedAt, now)}` : ", not used yet"}
                </span>
              </span>
              <button
                type="button"
                className="ghost small danger"
                disabled={busy !== null}
                onClick={() => disconnect(app.id)}
              >
                Disconnect
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
