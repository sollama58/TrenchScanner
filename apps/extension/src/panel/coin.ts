import { poolsOf } from "../content/coinPools";
import { holderTags } from "../shared/holders";
import { isMintAddress, mintsIn } from "../shared/mint";
import type { OverlayBubbleMap } from "../shared/types";

/**
 * The panel's lookup (user ask 2026-10-25): any coin by its address, with its card, bubble map and
 * top holders tagged as the holder markers tag them on a coin's page. Built with DOM calls only.
 */

/** How many of the map's top holders the list shows. */
export const HOLDERS_SHOWN = 20;

/**
 * Axiom's /meme/ and Terminal's /trade/solana/ links name the coin's pool (its Pump.fun curve or
 * PumpSwap pool), not the coin. Axiom's /t/ links and every other site's name the coin itself.
 */
const POOL_LINK =
  /(?:axiom\.trade\/meme|padre\.gg\/trade\/solana)\/([1-9A-HJ-NP-Za-km-z]{32,44})(?![1-9A-HJ-NP-Za-km-z])/;

/**
 * The coin a pasted text names: an address, or a link with one (a site's coin page). A pool link
 * is matched against the coins the panel already knows by their pools (coinPools.ts); one it
 * can't match comes back as `pool`, to be said so, not looked up as if it were the coin (bug scan
 * 2026-12-16: an Axiom /meme/ link looked up the pool and answered "not tracked").
 */
export function coinFrom(
  text: string,
  known: readonly string[] = [],
): { mint: string } | { pool: string } | null {
  const t = text.trim();
  if (isMintAddress(t)) return { mint: t };
  const pool = POOL_LINK.exec(t)?.[1];
  if (pool && isMintAddress(pool)) {
    const mint = known.find((m) => m === pool || poolsOf(m).includes(pool));
    return mint ? { mint } : { pool };
  }
  const mint = mintsIn(t)[0];
  return mint ? { mint } : null;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The map's top holders, largest first, each with its share and the map's tags. */
export function holderList(
  map: OverlayBubbleMap,
  colors: { risk: string; mid: string; link: string },
): HTMLElement {
  const box = el("div", "holders");
  const holders = [...map.holders].sort((a, b) => b.pct - a.pct).slice(0, HOLDERS_SHOWN);
  for (const holder of holders) {
    const row = el("div", "holder");
    const wallet = el("a", "", `${holder.wallet.slice(0, 4)}…${holder.wallet.slice(-4)}`);
    if (isMintAddress(holder.wallet)) wallet.href = `https://solscan.io/account/${holder.wallet}`;
    wallet.target = "_blank";
    wallet.rel = "noopener noreferrer";
    row.append(wallet);
    for (const tag of holderTags(holder, map, colors)) {
      const b = el("b", "htag", tag.text);
      b.title = tag.why;
      b.style.setProperty("--t", tag.color);
      row.append(b);
    }
    row.append(el("span", "pct", `${holder.pct.toFixed(2)}%`));
    box.append(row);
  }
  return box;
}
