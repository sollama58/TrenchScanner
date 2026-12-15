#!/usr/bin/env python3
"""Load vs live-page freshness at decisions, per (day, hour), 12-06..12-15 (event rows, outcomes export).
Load = event rows (decisions) in the hour. Freshness = share of decisions with a page <=3 min (shapeAgeSec<=180),
<=5 min (shapeAgeSec set), and with no page <=15 min (shapeAgeSec and recentBuyersRead null).
Pooled by load bucket with Wilson 95% intervals. Also shapeTrades>100 (a page extended by the logs feed: a
Helius page holds <=100 transactions). Usage: python3 -I hourly_load.py <outcomes.jsonl.gz>"""
import gzip, json, sys, math
from collections import defaultdict, Counter
def wilson(k, n, z=1.96):
    if n == 0: return (float('nan'),)*3
    p = k/n; d = 1 + z*z/n; c = p + z*z/(2*n); h = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n))
    return p, (c-h)/d, (c+h)/d
DAYS = {"2026-12-06","2026-12-07","2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"}
cells = defaultdict(list)
for line in gzip.open(sys.argv[1], "rt"):
    r = json.loads(line)
    if r.get("sampleKind") != "event": continue
    d = r["anchorAt"][:10]
    if d not in DAYS: continue
    f = r.get("features") or {}
    cells[(d, r["anchorAt"][11:13])].append((f.get("shapeAgeSec"), f.get("recentBuyersRead"), f.get("shapeTrades")))
buckets = [(0, 20), (20, 30), (30, 40), (40, 50), (50, 999)]
agg = {b: Counter() for b in buckets}
for (d, h), rows in cells.items():
    n = len(rows)
    b = next(b for b in buckets if b[0] <= n < b[1])
    c = agg[b]; c["hours"] += 1; c["n"] += n
    for a, rbr, tr in rows:
        if a is not None:
            c["le5"] += 1
            if a <= 180: c["le3"] += 1
            if a <= 60: c["le1"] += 1
        elif rbr is None: c["none"] += 1
        if tr is not None and tr > 100: c["logs"] += 1
print("decisions in the hour | hours | rows | page<=1m | page<=3m [95%] | page<=5m [95%] | no page<=15m | logs-extended page (shapeTrades>100)")
for b in buckets:
    c = agg[b]; n = c["n"]
    if n == 0: continue
    p3 = wilson(c["le3"], n); p5 = wilson(c["le5"], n)
    print(f"{b[0]}-{b[1] if b[1] < 999 else ''} | {c['hours']} | {n} | {100*c['le1']/n:.1f}% | {100*p3[0]:.1f}% [{100*p3[1]:.1f}, {100*p3[2]:.1f}] | {100*p5[0]:.1f}% [{100*p5[1]:.1f}, {100*p5[2]:.1f}] | {100*c['none']/n:.1f}% | {100*c['logs']/n:.1f}%")
