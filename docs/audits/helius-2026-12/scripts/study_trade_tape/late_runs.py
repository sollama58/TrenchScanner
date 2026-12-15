#!/usr/bin/env python3
"""How often a called coin made its 24h peak after the tape's window (anchor + 30 min) at 2x or more of
the anchor price: the coins where a wallet holding at the window's end could book a 2x only the closing
read sees. Event rows that a seat called (seatCalls non-empty), outcomes export.
Usage: python3 -I late_runs.py <outcomes_21d.jsonl.gz>  Aggregates only."""
import gzip, json, sys, math
from datetime import datetime
def ts(s): return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
def wilson(k, n, z=1.96):
    p = k/n; d = 1+z*z/n; c = (p+z*z/(2*n))/d; h = z*math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d
    return 100*(c-h), 100*(c+h)
n = late2 = late2_over1h = late4 = 0
with gzip.open(sys.argv[1], "rt") as fh:
    for line in fh:
        r = json.loads(line)
        if r["sampleKind"] != "event" or not r.get("seatCalls"):
            continue
        a = r.get("anchorPriceUsd"); p24 = r.get("peak24hPriceUsd"); at = r.get("peak24hAt"); p1 = r.get("peak1hPriceUsd")
        if not (a and p24 and at and r.get("finalized24hAt")):
            continue
        n += 1
        after = ts(at) > ts(r["anchorAt"]) + 1800
        if after and p24 >= 2 * a:
            late2 += 1
            if not p1 or p24 > p1: late2_over1h += 1
        if after and p24 >= 4 * a:
            late4 += 1
print(f"called event rows with a 24h grade: {n}")
for name, k in (("24h peak after window >= 2x anchor", late2), ("... and above the 1h peak", late2_over1h), ("24h peak after window >= 4x anchor", late4)):
    lo, hi = wilson(k, n); print(f"{name}: {k} = {100*k/n:.1f}% [{lo:.1f}-{hi:.1f}]")
