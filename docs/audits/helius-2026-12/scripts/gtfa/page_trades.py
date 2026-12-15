#!/usr/bin/env python3
"""Trades per live-tape page at decisions (event rows 12-08..12-14 excl 12-12), split by whole-history flag.
A Helius page is 100 succeeded transactions on the mint; shapeTrades = trades parsed from it (or a logs-extended page, up to 500).
Usage: python3 -I page_trades.py <outcomes.jsonl.gz>"""
import gzip, json, sys
days = {"2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"}
part, whole = [], []
for line in gzip.open(sys.argv[1], "rt"):
    r = json.loads(line)
    if r.get("sampleKind") != "event" or r["anchorAt"][:10] not in days: continue
    f = r.get("features") or {}
    t, w = f.get("shapeTrades"), f.get("shapeWholeHistory")
    if t is None or w is None: continue
    (whole if w in (1, True) else part).append(t)
def q(xs):
    xs = sorted(xs); return [xs[int(p*(len(xs)-1))] for p in (0.1,0.25,0.5,0.75,0.9)]
print("not whole history n", len(part), "quantiles", q(part), "share <=100:", sum(1 for x in part if x <= 100)/len(part))
print("whole history n", len(whole), "quantiles", q(whole))
