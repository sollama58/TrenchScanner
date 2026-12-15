#!/usr/bin/env python3
"""Tabulate /stats/ops/api-usage/trade-tape reads: tapes, pages (calls) and trades by day x reason x source x status.
Usage: python3 -I trade_tape_lanes.py <tradetape.json>"""
import json, sys
from collections import defaultdict
d = json.load(open(sys.argv[1]))
cols = d["columns"]; ix = {c: i for i, c in enumerate(cols)}
keys = sorted({(r[ix["reason"]], r[ix["source"]], r[ix["status"]]) for r in d["reads"]})
days = sorted({r[ix["day"]] for r in d["reads"]})
cell = defaultdict(lambda: [0, 0, 0])
for r in d["reads"]:
    c = cell[(r[ix["day"]], r[ix["reason"]], r[ix["source"]], r[ix["status"]])]
    c[0] += r[ix["tapes"]]; c[1] += r[ix["calls"]]; c[2] += r[ix["trades"]]
print("| Day | " + " | ".join(f"{a}/{b}/{c}" for a, b, c in keys) + " | pages total |")
print("|---|" + "---:|" * (len(keys) + 1))
for day in days:
    tot = sum(cell[(day,) + k][1] for k in keys)
    print(f"| {day} | " + " | ".join(
        (lambda c: f"{c[0]} tapes, {c[1]:,} pg, {c[2]:,} tr" if c[0] or c[1] else "")(cell[(day,) + k]) for k in keys) + f" | {tot:,} |")
