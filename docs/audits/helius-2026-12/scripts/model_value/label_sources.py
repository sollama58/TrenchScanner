#!/usr/bin/env python3
"""How many training labels lean on the curve tape (rule 5/6 fine ticks) and the trade tape.

Usage: python -I label_sources.py <event_rows.jsonl> <outcomes_21d.jsonl.gz>
Counts over the kept (training) event rows: label rule, curve-tape coverage of the label window,
and the win rate by rule. Plus, on all export rows, fillSource (fill target graded from curve-tape
1-second bars vs minute bars) and stopCause presence (written by the trade tape). Aggregates only.
"""
import gzip
import json
import math
import sys
from collections import Counter, defaultdict

rows_path, exp_path = sys.argv[1:3]


def wilson(k, n, z=1.96):
    if n == 0:
        return (float("nan"), float("nan"))
    p = k / n
    den = 1 + z * z / n
    c = (p + z * z / (2 * n)) / den
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return (100 * (c - h), 100 * (c + h))


rule = Counter()
wins = Counter()
covered = Counter()
for line in open(rows_path):
    r = json.loads(line)
    if not r["keep"]:
        continue
    k = r["labelRule"]
    rule[k] += 1
    wins[k] += 1 if (r["labelValue"] or 0) > 0 else 0
    cov = r.get("curveTapeCoveredMs")
    covered[(k, bool(cov and cov > 0))] += 1
n = sum(rule.values())
print(f"kept training rows: {n}")
print("| label rule | rows | share | 2x rate [95%] | curve tape covered part of the window |")
print("|---|---:|---:|---|---:|")
for k in sorted(rule):
    lo, hi = wilson(wins[k], rule[k])
    print(f"| {k} | {rule[k]} | {100 * rule[k] / n:.1f}% | {100 * wins[k] / rule[k]:.1f}% [{lo:.1f}-{hi:.1f}] | {covered[(k, True)]} |")

fill = defaultdict(Counter)
stop = defaultdict(Counter)
with gzip.open(exp_path, "rt") as fh:
    for line in fh:
        r = json.loads(line)
        kind = r["sampleKind"]
        fill[kind][r.get("fillSource")] += 1
        stop[kind]["stopCause set" if r.get("stopCause") else "none"] += 1
print("\nfillSource by sample kind:", {k: dict(v) for k, v in fill.items()})
print("stopCause by sample kind:", {k: dict(v) for k, v in stop.items()})
