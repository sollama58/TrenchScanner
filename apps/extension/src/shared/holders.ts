import type { OverlayBubbleHolder, OverlayBubbleMap } from "./types";

/**
 * What TrenchScanner's bubble map says of one top holder, as short tags: the holder markers on a
 * coin's page (content/holderMarks.ts) and the panel's lookup (panel/coin.ts) show the same.
 */

/** Cluster colours, by cluster index: one per funder on the map. */
export const CLUSTER_COLORS = [
  "#ff7a35",
  "#3fd7c9",
  "#b48cff",
  "#ffd166",
  "#ff5fa2",
  "#5cc8ff",
  "#8be36b",
  "#ff9b6a",
];

export interface HolderTag {
  text: string;
  color: string;
  why: string;
}

/**
 * A launch-block buyer's tag (user ask 2026-12-08): "B0" for the create's own block, "B1" for the
 * next one, where snipers that just miss block zero land; "B0/1" from an API that doesn't say which.
 */
function blockTag(block: 0 | 1 | null | undefined, color: string): HolderTag {
  if (block === 0)
    return { text: "B0", color, why: "Block 0 sniper: bought in the launch's own block, likely bundled" };
  if (block === 1)
    return {
      text: "B1",
      color,
      why: "Block 1 sniper: bought in the block right after the launch, likely bundled",
    };
  return { text: "B0/1", color, why: "Bought in the launch block or the next one: likely bundled" };
}

/** What the map says of one holder, as chips; none for a plain one. */
export function holderTags(
  holder: OverlayBubbleHolder,
  map: OverlayBubbleMap,
  colors: { risk: string; mid: string; link: string },
): HolderTag[] {
  const tags: HolderTag[] = [];
  if (holder.cluster !== null) {
    const c = map.clusters[holder.cluster];
    tags.push({
      text: `C${holder.cluster + 1}`,
      color: CLUSTER_COLORS[holder.cluster % CLUSTER_COLORS.length]!,
      why: c
        ? `Cluster ${holder.cluster + 1}: ${c.count} wallets one funder paid for, ${c.pct.toFixed(1)}% of supply${c.creatorLinked ? ", linked to the creator" : ""}`
        : `Cluster ${holder.cluster + 1}`,
    });
  }
  if (holder.sameTime !== null)
    tags.push({ text: "SAME", color: colors.mid, why: "Funded in the same minute as other top holders" });
  if (holder.trait === "washed")
    tags.push({
      text: "WASH",
      color: colors.risk,
      why: "Bought back a bundle sold in the same block at launch",
    });
  if (holder.trait === "blockZero") tags.push(blockTag(holder.block, colors.risk));
  if (holder.trait === "sniper") tags.push({ text: "SNPR", color: colors.risk, why: "Sniper" });
  if (holder.trait === "fresh") tags.push({ text: "FRESH", color: colors.mid, why: "Fresh wallet" });
  if (holder.trait === "empty")
    tags.push({ text: "EMPTY", color: colors.mid, why: "Wallet holding nothing else" });
  if (holder.cex) tags.push({ text: "CEX", color: colors.link, why: "Funded from an exchange" });
  if (holder.creatorTied) tags.push({ text: "DEV", color: colors.risk, why: "Tied to the dev" });
  return tags;
}

/** The launch blocks' wallets among the map's top holders: how many, and their share of supply. */
export function blockTotals(map: OverlayBubbleMap): { block: 0 | 1 | null; count: number; pct: number }[] {
  const out = new Map<0 | 1 | null, { count: number; pct: number }>();
  for (const h of map.holders) {
    if (h.trait !== "blockZero") continue;
    const block = h.block ?? null;
    const t = out.get(block) ?? { count: 0, pct: 0 };
    t.count += 1;
    t.pct += h.pct;
    out.set(block, t);
  }
  return ([0, 1, null] as const).flatMap((block) => {
    const t = out.get(block);
    return t ? [{ block, count: t.count, pct: Math.round(t.pct * 100) / 100 }] : [];
  });
}
