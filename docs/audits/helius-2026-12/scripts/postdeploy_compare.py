#!/usr/bin/env python3
"""Helius credits after the 2026-12-15 23:29 deploy against the same UTC hours of 12-14, total and by
feature (top level and second level). Aggregates only. Usage: postdeploy_compare.py <after> <before>"""
import json, sys
from collections import defaultdict
def load(p):
    d = json.load(open(p)); ix = {c: i for i, c in enumerate(d["columns"])}
    return [(r[ix["t"]], r[ix["process"]], r[ix["feature"]], r[ix["method"]], r[ix["credits"]]) for r in d["rows"]]
after = [r for r in load(sys.argv[1]) if r[0] >= "2026-12-16T00" ]
before = load(sys.argv[2])
hours_after = sorted({r[0][11:13] for r in after})
# complete hours only: drop the current hour
full = hours_after[:-1]
A = [r for r in after if r[0][11:13] in full]
B = [r for r in before if r[0][11:13] in full]
def agg(rows, key):
    d = defaultdict(float)
    for r in rows: d[key(r)] += r[4]
    return d
ta, tb = sum(r[4] for r in A), sum(r[4] for r in B)
n = len(full)
print(f"hours compared: {full[0]}:00-{full[-1]}:59 UTC ({n} h), 12-16 vs 12-14")
print(f"total: {ta:,.0f} vs {tb:,.0f} ({(ta/tb-1)*100:+.1f}%); per day pace {ta/n*24:,.0f} vs {tb/n*24:,.0f}")
def feat(r):
    f = r[2]; parts = f.split("/")
    if parts[0] == "stream": return f
    return "/".join(parts[:2]) if parts[0] in ("scan", "entry-fast-path", "curve-tape") else parts[0]
fa, fb = agg(A, feat), agg(B, feat)
keys = sorted(set(fa) | set(fb), key=lambda k: -(fb.get(k, 0) + fa.get(k, 0)))
print("| feature | 12-14 same hours | 12-16 | change | per day 12-16 |\n|---|---:|---:|---:|---:|")
for k in keys[:40]:
    a, b = fa.get(k, 0), fb.get(k, 0)
    ch = f"{(a/b-1)*100:+.0f}%" if b else "new"
    print(f"| {k} | {b:,.0f} | {a:,.0f} | {ch} | {a/n*24:,.0f} |")
