#!/usr/bin/env python3
"""Per (process, feature) Helius credits: 12-14 and the mean of the full ordinary days
(12-08..12-14 without 12-12, the credits-out day), with the main methods. Aggregates only.
Usage: python3 -I inventory_table.py <helius day-grain json>"""
import json, sys
from collections import defaultdict
d = json.load(open(sys.argv[1])); ix = {c: i for i, c in enumerate(d["columns"])}
DAYS = ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-13", "2026-12-14"]
by = defaultdict(lambda: defaultdict(float)); meth = defaultdict(lambda: defaultdict(float)); tot = defaultdict(float)
for r in d["rows"]:
    day = r[ix["t"]][:10]
    if day not in DAYS: continue
    k = (r[ix["process"]], r[ix["feature"]]); c = r[ix["credits"]]
    by[k][day] += c; tot[day] += c
    if day == "2026-12-14": meth[k][r[ix["method"]]] += c
mean_tot = sum(tot[x] for x in DAYS) / len(DAYS)
rows = sorted(by, key=lambda k: -sum(by[k].values()))
print(f"| process | feature | 12-14 | mean 6 days | share | main methods 12-14 |\n|---|---|---:|---:|---:|---|")
acc = 0
for k in rows:
    m = sum(by[k].get(x, 0) for x in DAYS) / len(DAYS); acc += m
    ms = ", ".join(f"{a} {b:,.0f}" for a, b in sorted(meth[k].items(), key=lambda t: -t[1])[:3])
    print(f"| {k[0]} | {k[1]} | {by[k].get('2026-12-14',0):,.0f} | {m:,.0f} | {m/mean_tot:.1%} | {ms} |")
print(f"\ntotal 12-14 {tot['2026-12-14']:,.0f}; mean {mean_tot:,.0f}; rows {len(rows)}; sum of rows {acc:,.0f}")
