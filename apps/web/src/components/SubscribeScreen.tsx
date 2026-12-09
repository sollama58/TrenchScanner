import { useState } from "react";
import type { Subscription } from "../api";
import { ago } from "../format";
import { BurnPanel } from "./BurnPanel";
import { BuyAsdfDialog } from "./BuyAsdfDialog";
import { PrivyWalletPanel } from "./PrivyWalletPanel";
import { ArcadeCard, ArcadeSteps } from "./ArcadeParts";
import "./arcade.css";

/**
 * Step 2 of #login (user ask 2026-12-09): a signed-in wallet without access subscribes here, by
 * burning $ASDFASDFA, in the landing's Arcade look. Shown in place of every tab until it has access
 * (App.tsx AccessGate), so it needs no address of its own.
 */
export function SubscribeScreen({
  sub,
  walletAddress,
  onCredited,
}: {
  sub: Subscription;
  walletAddress: string;
  onCredited: () => void;
}) {
  // A finished access buy remounts the burn panel, so it reads the new balance at once.
  const [buys, setBuys] = useState(0);
  // The Buy $ASDFASDFA popup, from the burn panel's "Get $ASDFASDFA" (with a credit pick's SOL).
  const [buying, setBuying] = useState<{ sol?: number } | null>(null);
  return (
    <section className="arc arc-subscribe" aria-labelledby="arc-subscribe-title">
      <ArcadeSteps at={2} />
      <h2 id="arc-subscribe-title">{sub.expiresAt ? "Top up." : "One burn to start."}</h2>
      <p className="arc-lead">
        {sub.expiresAt ? `Your access ended ${ago(sub.expiresAt)}. ` : ""}Burn $ASDFASDFA for access. It
        follows your wallet.
      </p>
      <ArcadeCard title="SUBSCRIBE">
        <div className="arc-card-body">
          {/* A Privy wallet starts empty: where to send SOL comes first. */}
          <PrivyWalletPanel compact />
          <BurnPanel
            key={buys}
            walletAddress={walletAddress}
            onCredited={onCredited}
            onGetAsdf={sub.price ? (sol) => setBuying({ sol }) : undefined}
          />
        </div>
      </ArcadeCard>
      {buying && sub.price && (
        <BuyAsdfDialog
          owner={walletAddress}
          mint={sub.price.mint}
          initialSol={buying.sol}
          onClose={() => setBuying(null)}
          onBought={() => setBuys((n) => n + 1)}
        />
      )}
    </section>
  );
}
