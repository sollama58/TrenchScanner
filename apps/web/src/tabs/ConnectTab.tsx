import { useEffect, useState } from "react";
import { api, post, type OAuthConnectRequest } from "../api";
import { connectRequestId } from "../routes";

/**
 * #connect?request=<id> (Agentic Trading, 2026-12-09): an AI app (claude.ai, ChatGPT, Cursor, a
 * user's own agent) asks to read this account's alerts through the MCP server. The API's OAuth
 * authorize endpoint sends the browser here; Allow or Deny sends it back to the app with a code or
 * an error. The app's name is its own claim, so the page also shows where the answer goes: that
 * address is what a look-alike can't fake.
 */

export function ConnectTab() {
  const [id] = useState(() => connectRequestId(window.location.hash));
  const [req, setReq] = useState<OAuthConnectRequest | null>(null);
  const [error, setError] = useState<string | null>(
    id ? null : "This link is missing its request. Start again from the app.",
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return;
    let live = true;
    api<OAuthConnectRequest>(`/oauth/requests/${id}`)
      .then((body) => live && setReq(body))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [id]);

  const decide = (allow: boolean) => {
    if (!id) return;
    setBusy(true);
    setError(null);
    post<{ redirectTo: string }>(`/oauth/requests/${id}/decision`, { allow })
      .then((body) => window.location.assign(body.redirectTo))
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        setBusy(false);
      });
  };

  return (
    <div className="stack">
      <section className="panel">
        <header className="section-head">
          <div>
            <span className="eyebrow">MCP server</span>
            <h2>Connect an app</h2>
          </div>
        </header>
        {error && <p className="error small">{error}</p>}
        {!req && !error && <p className="small muted">Loading the request…</p>}
        {req && (
          <>
            <p>
              <strong>{req.client.name}</strong> wants to read TrenchScanner for you: new alerts, coin
              details, price history, the track record and market conditions.
            </p>
            <p className="small muted">
              It can&apos;t trade, move funds, change your settings or see your wallets. Your answer goes to{" "}
              <code className="num">{req.redirectTo}</code>
              {req.client.verified && req.client.idHost ? (
                <>
                  , and the app is identified by <code className="num">{req.client.idHost}</code>.
                </>
              ) : (
                <>. The app named itself, so only allow it if you started this connection.</>
              )}
            </p>
            {req.client.uri && (
              <p className="small muted">
                App site: <code className="num">{req.client.uri}</code>
              </p>
            )}
            <p className="small muted">
              You can disconnect it at any time in Settings, under Connected apps.
            </p>
            <p>
              <button type="button" className="primary" disabled={busy} onClick={() => decide(true)}>
                Allow
              </button>{" "}
              <button type="button" disabled={busy} onClick={() => decide(false)}>
                Deny
              </button>
            </p>
          </>
        )}
      </section>
    </div>
  );
}
