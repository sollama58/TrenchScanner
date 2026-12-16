#!/usr/bin/env python3
"""Rug proxy on alerted coins: share whose 1-hour drawdown reached -80% or worse, before vs after the
2026-12-15 23:30 UTC deploy (distinct coins whose first hour has passed). Aggregates only."""
import gzip, json, math, sys
def wilson(k, n, z=1.96):
    if n == 0: return (0, 0)
    p = k/n; d = 1 + z*z/n; c = p + z*z/(2*n); h = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n))
    return ((c-h)/d, (c+h)/d)
rows = [json.loads(l) for l in gzip.open(sys.argv[1], "rt")]
from datetime import datetime, timedelta, timezone
# rows whose first hour has passed when the export was pulled
CLOSED = (datetime.fromisoformat(max(r["createdAt"] for r in rows).replace("Z", "+00:00")) - timedelta(hours=1)).isoformat()[:19]
for name, lo, hi in [("48 h before", "2026-12-13T23:30", "2026-12-15T23:30"), ("after deploy", "2026-12-15T23:30", "2026-12-17")]:
    coins = {}
    for r in rows:
        if lo <= r["createdAt"] < min(hi, CLOSED) and r.get("maxDrawdown1hPct") is not None:
            coins.setdefault(r["tokenId"], r["maxDrawdown1hPct"])
    n = len(coins); k = sum(1 for v in coins.values() if v <= -80); a, b = wilson(k, n)
    print(f"{name:13s} alerted coins with a closed hour={n:4d}  fell 80% within 1 h: {k/max(n,1):.1%} [{a:.1%}, {b:.1%}]")
