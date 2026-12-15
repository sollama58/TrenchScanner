#!/usr/bin/env python3
"""Page-age histogram at decision, first decisions of a coin vs later ones, 6 full days (12-08..12-14 excl 12-12).
Also how often a first decision's page was extended from the logs feed (shapeTrades > 100), and the
age histogram by whether the curve tape covered the decision (curveCoveredSec set).
Usage: python3 -I age_first.py <outcomes.jsonl.gz>"""
import gzip, json, sys
from collections import defaultdict, Counter
FULL = {"2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"}
tok = defaultdict(list)
for line in gzip.open(sys.argv[1], "rt"):
    r = json.loads(line)
    if r.get("sampleKind") != "event": continue
    f = r.get("features") or {}
    tok[r["tokenId"]].append((r["anchorAt"], f.get("shapeAgeSec"), f.get("recentBuyersRead"), f.get("shapeTrades"), f.get("curveCoveredSec")))
BINS = [(0,15),(15,30),(30,60),(60,90),(90,120),(120,180),(180,240),(240,301)]
def cat(a, rbr):
    if a is not None:
        for lo, hi in BINS:
            if lo <= a < hi: return f"{lo}-{hi}s"
        return "240-301s"
    return "5-15m" if rbr is not None else "none"
order = [f"{lo}-{hi}s" for lo, hi in BINS] + ["5-15m", "none"]
first, later = Counter(), Counter()
curve = {True: Counter(), False: Counter()}
gap = Counter()
for t, rows in tok.items():
    rows.sort()
    for i, (at, a, rbr, tr, cv) in enumerate(rows):
        if at[:10] not in FULL: continue
        c = cat(a, rbr)
        (first if i == 0 else later)[c] += 1
        curve[cv is not None][c] += 1
        if i > 0:
            from datetime import datetime
            d = (datetime.fromisoformat(at.replace("Z","+00:00")) - datetime.fromisoformat(rows[i-1][0].replace("Z","+00:00"))).total_seconds()/60
            gap[min(int(d//30)*30, 240)] += 1
for name, c in (("first", first), ("later", later), ("curve tape present", curve[True]), ("curve tape absent", curve[False])):
    n = sum(c.values())
    print(name, n, " | ".join(f"{k} {100*c[k]/n:.1f}%" for k in order))
print("minutes since the coin's previous event row (later decisions):", sorted(gap.items()))
