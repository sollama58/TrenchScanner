import { mintsIn } from "../shared/mint";
import type { Site } from "../shared/types";
import { poolsOf } from "./coinPools";

/**
 * A coin's own page on each site (saved pages, 2026-10-25): Axiom's /meme/<pair> (and /t/<mint>),
 * Terminal's /trade/solana/<pair>, GMGN's /sol/token/<mint>. The path names a pool on Axiom and
 * Terminal, so the coin is read from the page.
 */
const TOKEN_PATHS: Record<Site, RegExp> = {
  axiom: /^\/(meme|t)\/[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/,
  terminal: /^\/trade\/solana\/[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/,
  gmgn: /^\/sol\/token\//,
};

export function isTokenPage(site: Site, path: string): boolean {
  return TOKEN_PATHS[site].test(path);
}

/** Where a page names its coin: its explorer and launchpad links, and Terminal's copy button. */
const MINT_SOURCES: [selector: string, attr: string][] = [
  ["a[href^='https://solscan.io/token/']", "href"],
  ["a[href^='https://pump.fun/coin/']", "href"],
  ["[id^='button-copy-address-context-']", "id"],
];

/** The address in a coin page's path: a pool on Axiom's /meme/ and Terminal, the mint on Axiom's /t/. */
function pathAddress(site: Site, path: string): string | null {
  const m =
    site === "axiom"
      ? /^\/(?:meme|t)\/([1-9A-HJ-NP-Za-km-z]{32,44})(?![1-9A-HJ-NP-Za-km-z])/.exec(path)
      : site === "terminal"
        ? /^\/trade\/solana\/([1-9A-HJ-NP-Za-km-z]{32,44})(?![1-9A-HJ-NP-Za-km-z])/.exec(path)
        : null;
  return m?.[1] ?? null;
}

/** A link to another coin's page, or a list row of one: what it names is not this page's coin. */
const OTHER_COIN =
  "a[href*='/meme/'], a[href*='/trade/solana/'], a[href*='/sol/token/'], [data-trenches-item]";

/**
 * The coin a token page shows. On Axiom and Terminal the path names the coin's pool, so the coin
 * the page names whose Pump.fun curve or PumpSwap pool that is, or which the path names itself, is
 * the page's coin (user report 2026-12-08: counting links alone picked another coin when the
 * page's trending bar, watchlist or trades named it more often than its header named its own).
 * Otherwise (another launchpad's pool) the address its links name most often, leaving out links
 * inside another coin's link or row. GMGN's path is the mint itself.
 */
export function pageMint(root: ParentNode, site: Site, path: string): string | null {
  if (site === "gmgn") {
    const fromPath = mintsIn(path.split("/").pop()?.split("_").pop() ?? "")[0];
    if (fromPath) return fromPath;
  }
  const named = pathAddress(site, path);
  const counts = new Map<string, number>();
  for (const [selector, attr] of MINT_SOURCES) {
    for (const el of root.querySelectorAll(selector)) {
      const mint = mintsIn(el.getAttribute(attr) ?? "")[0];
      if (!mint) continue;
      const row = el.parentElement?.closest(OTHER_COIN);
      if (row && !(named && (row.getAttribute("href") ?? "").includes(named))) continue;
      counts.set(mint, (counts.get(mint) ?? 0) + 1);
    }
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([mint]) => mint);
  if (named) {
    const own = ranked.find((mint) => mint === named || poolsOf(mint).includes(named));
    if (own) return own;
  }
  return ranked[0] ?? null;
}

/** The site's tab strip under the chart (Trades, Positions, Holders, Top Traders…), or null. */
export function findTabStrip(root: Document): Element | null {
  const walker = root.createTreeWalker(root.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent?.trim() !== "Top Traders") continue;
    const tab = node.parentElement?.closest("button, [role='tab']");
    const strip = tab?.parentElement;
    if (strip && /Holders/.test(strip.textContent ?? "") && strip.children.length >= 3) return strip;
  }
  return null;
}
