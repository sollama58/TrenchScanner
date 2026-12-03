import { useEffect, useState, type ReactNode } from "react";
import { asylApi } from "./asylApi";

/**
 * Asyl's on/off switch, as the site sees it (ASYL_ENABLED on the api, user decision 2026-12-03:
 * switched off while Helius spend was over its daily limit). Off, the page shows a notice in place
 * of the app, so nothing on it asks the api for a read; the api refuses every Asyl call anyway.
 * If the status can't be read, the app opens and says so itself when the api is down.
 */
export function AsylGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<"loading" | "on" | "off">("loading");

  useEffect(() => {
    let live = true;
    asylApi
      .status()
      .then((s) => live && setState(s.enabled ? "on" : "off"))
      .catch(() => live && setState("on"));
    return () => {
      live = false;
    };
  }, []);

  if (state === "loading") return <div className="asyl-loading">ASYL</div>;
  if (state === "on") return <>{children}</>;
  return (
    <div className="asyl-gate">
      <div className="asyl-gate-card" role="alert">
        <h1 className="asyl-wordmark">ASYL</h1>
        <p className="asyl-gate-lede asyl-gate-note">Asyl has been temporarily disabled.</p>
        <p className="asyl-gate-lede asyl-muted">
          Wallet maps and chain reads are switched off for now. Your saved maps are kept and will be here when
          it&apos;s back.
        </p>
        <p className="asyl-gate-lede">
          <a href="https://trenchscanner.app">Go to TrenchScanner</a>
        </p>
      </div>
    </div>
  );
}
