"""Per-input fill by sample kind (event / hourly / entry / match / second) for the holder-side inputs,
from the saved stats_features file (2026-12-15 11:38-17:38 UTC)."""
import json
RAW = "/tmp/claude-0/s/807032852421/scratchpad/audit/raw/stats_features_20261215T173814Z.json"
d = json.load(open(RAW))
names = ["emptyTop10WalletPct", "freshTop10WalletPct", "freshTopHoldersChecked", "top10WalletsChecked",
         "linkedWalletCount", "linkedWalletPct", "linkedWalletsChecked", "linkedClusterCount", "cexFundedCount",
         "sameTimeFundedPct", "bundledWalletCount", "kolBundledPct", "bundledSupplyPct", "linkedCreatorPct",
         "transferredSupplyPct", "transferWalletCount",
         "blockZeroHeldPct", "blockZeroBuyers", "sniperTop10WalletPct", "sniperTopHolderCount",
         "firstBuyersHolding", "firstBuyersHoldingCut", "firstBuyersSupplyPct", "firstBuyersSeen", "washSoldPct2",
         "washHeldPct2", "devHolding", "freshLaunchBuyerPct", "launchBundledBuyers", "devBuySupplyPct",
         "top10HolderPct", "largestHolderPct"]
kinds = ["event", "entry", "second", "hourly", "match"]
print("window", d["window"], "rowsByKind", d["rowsByKind"])
print("| input | " + " | ".join(f"{k} (n={d['kinds'][k]['rows']})" for k in kinds) + " |")
print("|---|" + "---:|" * len(kinds))
for n in names:
    cells = []
    for k in kinds:
        v = d["kinds"][k]["presentPct"].get(n)
        cells.append("n/a" if v is None else f"{v:.1f}")
    print(f"| {n} | " + " | ".join(cells) + " |")
