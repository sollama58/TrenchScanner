#!/usr/bin/env python3
"""Alerts per seat (modelName) a day and their 2x-in-15m rate with Wilson 95%, from the alerts export.
Usage: python3 -I seat_alerts.py <alerts_21d.jsonl.gz>  Aggregates only."""
import gzip, json, sys, math
from collections import defaultdict
def wilson(k, n, z=1.96):
    if n == 0: return (float('nan'), float('nan'))
    p = k/n; d = 1+z*z/n; c = (p+z*z/(2*n))/d; h = z*math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d
    return (c-h, c+h)
by = defaultdict(lambda: [0, 0, set(), set()])
days = set()
with gzip.open(sys.argv[1], "rt") as fh:
    for line in fh:
        a = json.loads(line)
        k = (a.get("modelName") or a.get("model") or "?")
        b = by[k]; b[0] += 1
        if a.get("hit2xIn15m"): b[1] += 1
        b[2].add(a["createdAt"][:10]); b[3].add(a["tokenId"])
        days.add(a["createdAt"][:10])
nd = len(days)
print(f"days {nd} ({min(days)}..{max(days)})")
print("| seat | alerts | per day | coins | 2x in 15m | Wilson 95% |")
print("|---|---:|---:|---:|---:|---|")
for k, (n, w, ds, toks) in sorted(by.items(), key=lambda x: -x[1][0]):
    lo, hi = wilson(w, n)
    print(f"| {k} | {n} | {n/nd:.1f} | {len(toks)} | {100*w/n:.1f}% | {100*lo:.1f}-{100*hi:.1f} |")
