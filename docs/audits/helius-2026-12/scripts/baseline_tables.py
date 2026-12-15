#!/usr/bin/env python3
"""Build per-day, per-feature, per-method Helius credit tables from a saved
/stats/ops/api-usage/helius read (day grain).

Usage: python3 -I baseline_tables.py <helius.json> [day ...]
Prints markdown tables. Aggregates only; no production rows are written.
"""
import json
import sys
from collections import defaultdict

path = sys.argv[1]
days_wanted = set(sys.argv[2:])
d = json.load(open(path))
cols = d["columns"]
ix = {c: i for i, c in enumerate(cols)}
rows = d["rows"]

by_day = defaultdict(float)
by_day_proc = defaultdict(float)
by_day_feat = defaultdict(float)
by_day_meth = defaultdict(float)
by_day_feat_meth = defaultdict(lambda: [0, 0, 0, 0, 0.0])  # calls, requests, errors, 429, credits
for r in rows:
    day = r[ix["t"]][:10]
    p, f, m = r[ix["process"]], r[ix["feature"]], r[ix["method"]]
    c = r[ix["credits"]]
    by_day[day] += c
    by_day_proc[(day, p)] += c
    by_day_feat[(day, p, f)] += c
    by_day_meth[(day, m)] += c
    a = by_day_feat_meth[(day, p, f, m)]
    a[0] += r[ix["calls"]]
    a[1] += r[ix["requests"]]
    a[2] += r[ix["errors"]]
    a[3] += r[ix["rateLimited"]]
    a[4] += c

days = sorted(by_day)
print(f"source: {path}  from={d['from']} to={d['to']} countingSince={d['countingSince']}\n")
print("## Credits per UTC day\n")
print("| Day | Total | " + " | ".join(sorted({p for (_, p) in by_day_proc})) + " |")
procs = sorted({p for (_, p) in by_day_proc})
print("|---|---:|" + "---:|" * len(procs))
for day in days:
    print(f"| {day} | {by_day[day]:,.0f} | " + " | ".join(f"{by_day_proc.get((day, p), 0):,.0f}" for p in procs) + " |")

sel = [x for x in days if (not days_wanted or x in days_wanted)]
feats = sorted({(p, f) for (_, p, f) in by_day_feat})
print("\n## Credits by process/feature per day\n")
print("| Process | Feature | " + " | ".join(sel) + " |")
print("|---|---|" + "---:|" * len(sel))
last = sel[-1]
for p, f in sorted(feats, key=lambda pf: -by_day_feat.get((last, pf[0], pf[1]), 0)):
    vals = [by_day_feat.get((x, p, f), 0) for x in sel]
    if max(vals) < 50:
        continue
    print(f"| {p} | {f} | " + " | ".join(f"{v:,.0f}" for v in vals) + " |")

meths = sorted({m for (_, m) in by_day_meth})
print("\n## Credits by method per day\n")
print("| Method | " + " | ".join(sel) + " |")
print("|---|" + "---:|" * len(sel))
for m in sorted(meths, key=lambda m: -by_day_meth.get((last, m), 0)):
    vals = [by_day_meth.get((x, m), 0) for x in sel]
    print(f"| {m} | " + " | ".join(f"{v:,.0f}" for v in vals) + " |")

for day in sel[-2:]:
    print(f"\n## Feature x method on {day} (calls / requests / errors / 429 / credits)\n")
    print("| Process | Feature | Method | Calls | Requests | Errors | 429 | Credits | Share |")
    print("|---|---|---|---:|---:|---:|---:|---:|---:|")
    tot = by_day[day]
    items = [(k, v) for k, v in by_day_feat_meth.items() if k[0] == day]
    for (dd, p, f, m), a in sorted(items, key=lambda kv: -kv[1][4]):
        if a[4] < 20 and a[2] == 0:
            continue
        print(f"| {p} | {f} | {m} | {a[0]:,} | {a[1]:,} | {a[2]:,} | {a[3]:,} | {a[4]:,.0f} | {100*a[4]/tot:.1f}% |")
