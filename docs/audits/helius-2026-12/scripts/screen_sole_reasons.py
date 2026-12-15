#!/usr/bin/env python3
"""Screen rejections by rule, and how many coins only that rule rejected, from a saved
/stats/ops/screen read (latest snapshot per token found in the window). Aggregates only."""
import json, re, sys, collections
d = json.load(open(sys.argv[1]))
def rule(reason):  # collapse the numbers so one rule is one key
    return re.sub(r"\d+(\.\d+)?", "N", reason)
allc, sole = collections.Counter(), collections.Counter()
failing = 0
for r in d["recent"]:
    if r["passed"]: continue
    failing += 1
    rules = {rule(x) for x in r["reasons"]}
    for x in rules: allc[x] += 1
    if len(rules) == 1: sole[next(iter(rules))] += 1
print(f"window {d['window']}; screened {d['screened']}; recent rows {len(d['recent'])}; failing in recent {failing}")
print("| rule | rejects | only this rule |\n|---|---:|---:|")
for x, n in allc.most_common(): print(f"| {x[:90]} | {n} | {sole[x]} |")
