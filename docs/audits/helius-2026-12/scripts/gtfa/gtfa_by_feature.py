#!/usr/bin/env python3
"""gTFA (and trade-tape / liveTape / snipers related methods) credits by feature, per day; 12-14 and mean 12-08..12-14 excl 12-12.
Usage: python3 -I gtfa_by_feature.py <helius day json>"""
import json, sys
from collections import defaultdict
d = json.load(open(sys.argv[1]))
cols = d["columns"]; ix = {c: i for i, c in enumerate(cols)}
print("columns", cols)
cell = defaultdict(lambda: [0, 0, 0])  # calls, credits, errors
days = set()
for r in d["rows"]:
    day = r[ix["t"]][:10]; days.add(day)
    key = (day, r[ix["process"]], r[ix["feature"]], r[ix["method"]])
    c = cell[key]; c[0] += r[ix["calls"]]; c[1] += r[ix["credits"]]; c[2] += r[ix["errors"]]
full = ["2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"]
want = sys.argv[2] if len(sys.argv) > 2 else "getTransactionsForAddress"
feats = defaultdict(lambda: defaultdict(lambda: [0,0,0]))
for (day, proc, feat, meth), c in cell.items():
    if want == "*" or meth == want:
        k = (proc, feat, meth)
        for i in range(3): feats[k][day][i] += c[i]
rows = []
for k, byday in feats.items():
    d14 = byday.get("2026-12-14", [0,0,0])
    mean = sum(byday.get(x, [0,0,0])[1] for x in full) / len(full)
    rows.append((d14[1], mean, k, d14[0], d14[2], {x: byday.get(x,[0,0,0])[1] for x in sorted(days)}))
rows.sort(key=lambda r: -r[1])
print(f"{'process':16} {'feature':45} {'method':28} {'cr 12-14':>9} {'calls 12-14':>11} {'err':>5} {'mean6':>9}")
t14 = tm = 0
for r in rows:
    if r[1] < 5 and r[0] < 5: continue
    t14 += r[0]; tm += r[1]
    print(f"{r[2][0]:16} {r[2][1]:45} {r[2][2]:28} {r[0]:9,} {r[3]:11,} {r[4]:5,} {r[1]:9,.0f}")
print("total", f"{t14:,}", f"{tm:,.0f}")
if len(sys.argv) > 3:
    for r in rows[: int(sys.argv[3])]:
        print(r[2], r[5])
