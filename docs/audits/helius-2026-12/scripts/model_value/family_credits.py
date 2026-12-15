#!/usr/bin/env python3
"""Helius credits a day per model-input family, from the saved day-grain meter read.

Usage: python -I family_credits.py <raw/helius_*.json>
Family -> meter labels (process/feature[/method]) as in families.py. Prints markdown: 12-14 and the
mean of 12-08..12-14 excluding 12-12 (the brief's convention). Aggregates only.
"""
import json
import sys
from collections import defaultdict

d = json.load(open(sys.argv[1]))
ix = {c: i for i, c in enumerate(d["columns"])}
DAYS = ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-13", "2026-12-14"]

FAM = {
    "wallets": [("worker-scanner", f, None) for f in ("scan/wallets", "entry-fast-path/wallets", "scan/walletBackfill")],
    "linked": [("worker-scanner", f, None) for f in ("scan/linkedWallets", "entry-fast-path/linkedWallets")],
    "snipers": [("worker-scanner", f, None) for f in ("scan/snipers", "entry-fast-path/snipers", "scan/launchBuyers", "entry-fast-path/launchBuyers")],
    "liveTape (pages + tape-logs socket)": [("worker-scanner", f, None) for f in ("scan/liveTape", "entry-fast-path/liveTape", "stream/holders-curves-burns/tape-logs")],
    "curveTape (gMA round + curves socket)": [("worker-scanner", "worker-scanner", "getMultipleAccounts"), ("worker-scanner", "stream/holders-curves-burns/curves", None)]
    + [("worker-scanner", f, None) for f in ("curve-tape", "curve-tape/curves", "curve-tape/pools", "curve-tape/launchLab", "curve-tape/mayhemScreen")],
    "tradeTape (wallet books)": [("worker-scanner", "trade-tape", None)],
    "holderList (chain top holders + holders socket)": [("worker-scanner", f, None) for f in ("scan/onChainHolders", "entry-fast-path/onChainHolders", "stream/holders-curves-burns/holders", "scan/staleHolderLists")],
}

tot = defaultdict(float)
per = defaultdict(float)
for r in d["rows"]:
    day = r[ix["t"]][:10]
    p, f, m, c = r[ix["process"]], r[ix["feature"]], r[ix["method"]], r[ix["credits"]]
    tot[day] += c
    for fam, keys in FAM.items():
        for kp, kf, km in keys:
            if p == kp and f == kf and (km is None or m == km):
                per[(fam, day)] += c

print("| Family (meter labels) | 12-14 | mean 12-08..12-14 excl. 12-12 | share of 12-14 meter |")
print("|---|---:|---:|---:|")
for fam in FAM:
    v14 = per[(fam, "2026-12-14")]
    mean = sum(per[(fam, x)] for x in DAYS) / len(DAYS)
    print(f"| {fam} | {v14:,.0f} | {mean:,.0f} | {100 * v14 / tot['2026-12-14']:.1f}% |")
print(f"| meter total | {tot['2026-12-14']:,.0f} | {sum(tot[x] for x in DAYS) / len(DAYS):,.0f} | 100% |")
