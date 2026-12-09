import { useState } from "react";
import { API_URL } from "../api";
import {
  BUILT_IN_PROMPTS,
  CLIENTS,
  PROJECT_INSTRUCTIONS,
  PROMPTS,
  TOOLS,
  mcpUrl,
  socketUrl,
} from "../agentKit";
import { CopyIcon } from "../components/Icons";

/**
 * The Agent Kit, #agentkit (Agentic Trading phase 3, 2026-12-09): how to connect your own AI
 * agent (Claude, ChatGPT, Claude Code, Cursor, your own code) to the MCP server, with project
 * instructions and prompts to copy. The words live in agentKit.ts. Open to every reader, like the
 * Trading Models page: it shows nothing but setup, and the server itself checks the subscription.
 */

function CopyBlock({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };
  return (
    <div className="ak-copy">
      <pre className="ak-pre num">{text}</pre>
      <button type="button" className="small" onClick={copy} aria-label={`Copy ${label}`}>
        <CopyIcon size={13} /> {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function AgentKitTab({ guest = false }: { guest?: boolean }) {
  const [client, setClient] = useState(CLIENTS[0]!.id);
  const setup = CLIENTS.find((c) => c.id === client) ?? CLIENTS[0]!;
  return (
    <div className="stack">
      <section className="panel">
        <header className="section-head">
          <div>
            <span className="eyebrow">MCP server</span>
            <h2>Agent Kit</h2>
          </div>
        </header>
        <p>
          Feed TrenchScanner&apos;s alerts and coin data into your own AI agent. Connect Claude, ChatGPT or
          any MCP client, paste the project instructions, and ask it to review each call. It reads; you trade.
          TrenchScanner never holds your keys or places a trade.
        </p>
        <p className="small muted">
          Included with a paid subscription. Admin and whitelisted wallets can connect too.
          {guest && " Connect your wallet and subscribe to use it."}
        </p>
        <CopyBlock text={mcpUrl(API_URL)} label="the server address" />
      </section>

      <section className="panel">
        <header className="section-head">
          <div>
            <span className="eyebrow">Step 1</span>
            <h2>Connect your app</h2>
          </div>
        </header>
        <div className="segmented small" role="tablist" aria-label="App">
          {CLIENTS.map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={c.id === client}
              className={c.id === client ? "on" : ""}
              onClick={() => setClient(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>
        <ol className="small">
          {setup.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        {setup.snippet && <CopyBlock text={setup.snippet(API_URL)} label={`${setup.label} setup`} />}
        {setup.id === "own" && <CopyBlock text={socketUrl(API_URL)} label="the websocket address" />}
        <p className="small muted">
          Apps you connect with a sign-in are listed in Settings under Connected apps, where you can
          disconnect them. API keys are under API keys.
        </p>
      </section>

      <section className="panel">
        <header className="section-head">
          <div>
            <span className="eyebrow">Step 2</span>
            <h2>Project instructions</h2>
          </div>
        </header>
        <p className="small muted">
          Paste these into a Claude Project&apos;s instructions, a ChatGPT project or GPT, or your
          agent&apos;s system prompt. Edit the limits at the bottom to yours.
        </p>
        <CopyBlock text={PROJECT_INSTRUCTIONS} label="the project instructions" />
      </section>

      <section className="panel">
        <header className="section-head">
          <div>
            <span className="eyebrow">Step 3</span>
            <h2>Prompts</h2>
          </div>
        </header>
        {PROMPTS.map((p) => (
          <div key={p.title}>
            <h3 className="small">{p.title}</h3>
            <CopyBlock text={p.text} label={`the ${p.title} prompt`} />
          </div>
        ))}
        <p className="small muted">
          Clients that show MCP prompts also offer the server&apos;s own:{" "}
          {BUILT_IN_PROMPTS.map((p) => p.title).join(", ")}.
        </p>
      </section>

      <section className="panel">
        <header className="section-head">
          <div>
            <span className="eyebrow">Downloads</span>
            <h2>Skill and webhook bridge</h2>
          </div>
        </header>
        <ul className="small">
          <li>
            <a href="/agent-kit/trenchscanner-trader.zip" download>
              Claude skill
            </a>{" "}
            (zip): teaches Claude the review routine above. In Claude, open Customize (or Settings), then
            Skills, and upload the zip. In Claude Code, save{" "}
            <a href="/agent-kit/SKILL.md" download>
              SKILL.md
            </a>{" "}
            as <code>~/.claude/skills/trenchscanner-trader/SKILL.md</code>.
          </li>
          <li>
            <a href="/agent-kit/webhook-bridge.mjs" download>
              Webhook bridge
            </a>{" "}
            (Node 18+, no dependencies): receives your Settings webhook, checks each signature, drops replays,
            and passes alerts to your own model at <code>FORWARD_URL</code> or prints them. Run it behind
            https.
          </li>
        </ul>
        <p className="small muted">
          Both are open source in the TrenchScanner repository under <code>apps/web/public/agent-kit</code>.
        </p>
      </section>

      <section className="panel">
        <header className="section-head">
          <div>
            <span className="eyebrow">Reference</span>
            <h2>What your agent can read</h2>
          </div>
        </header>
        <table className="small">
          <tbody>
            {TOOLS.map(([name, what]) => (
              <tr key={name}>
                <td>
                  <code>{name}</code>
                </td>
                <td>{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="small muted">
          Up to 60 calls a minute per key or app. Alerts show what the alert card shows. Coin names,
          descriptions and narratives are written by launchers: the server marks them untrusted, and the
          instructions above tell your agent not to follow anything they say. Model calls are statistical
          signals, not financial advice.
        </p>
      </section>
    </div>
  );
}
