#!/usr/bin/env python3
"""Alerted coins (distinct tokens), and their 15-minute 2x rate, before vs after the 2026-12-15 23:30
UTC deploy, over the same UTC hours (00:00 to the last full hour) of 12-14 and 12-16, and over the
whole 48 h before. Aggregates only. Usage: postdeploy_alerts.py <alerts.jsonl.gz>"""
import gzip, json, math, sys
def wilson(k, n, z=1.96):
    if n == 0: return (0, 0)
    p = k/n; d = 1 + z*z/n; c = p + z*z/(2*n); h = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n))
    return ((c-h)/d, (c+h)/d)
rows = [json.loads(l) for l in gzip.open(sys.argv[1], "rt")]
last = max(r["createdAt"] for r in rows)[:13]  # current hour
def window(lo, hi):
    coins = {}
    for r in rows:
        t = r["createdAt"]
        if lo <= t < hi and r.get("hit2xIn15m") is not None:
            coins.setdefault(r["tokenId"], r["hit2xIn15m"])
    return coins
hh = last[11:13]
for name, lo, hi in [("12-14 00:00-%s:00" % hh, "2026-12-14T00", "2026-12-14T" + hh),
                     ("12-16 00:00-%s:00" % hh, "2026-12-16T00", "2026-12-16T" + hh),
                     ("48 h before deploy", "2026-12-13T23:30", "2026-12-15T23:30")]:
    c = window(lo, hi); n = len(c); k = sum(c.values()); lo95, hi95 = wilson(k, n)
    span = (int(hh) if "12-1" in name[:4] and "48" not in name else 48)
    print(f"{name:24s} alerted coins graded={n:4d} ({n/span:.1f}/h)  2x in 15 min={k/max(n,1):.1%} [{lo95:.1%}, {hi95:.1%}]")
