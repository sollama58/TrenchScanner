#!/usr/bin/env python3
"""Decisions on a page kept current by the tape-logs feed: shapeTrades above a Helius page's 100 transactions.
Distribution of shapeTrades over 100, their age at decision, and first vs later decisions (6 full days).
Usage: python3 -I logs_pages.py <outcomes.jsonl.gz>"""
import gzip, json, sys
from collections import Counter, defaultdict
FULL = {"2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"}
tok = defaultdict(list)
for line in gzip.open(sys.argv[1], "rt"):
    r = json.loads(line)
    if r.get("sampleKind") != "event": continue
    f = r.get("features") or {}
    tok[r["tokenId"]].append((r["anchorAt"], f.get("shapeTrades"), f.get("shapeAgeSec"), f.get("newBuyerShare5m"), f.get("shapeWholeHistory")))
n = 0; over = Counter(); ages = []; kind = Counter(); nb = Counter(); tr = []
for t, rows in tok.items():
    rows.sort()
    for i, (at, st, a, nbs, wh) in enumerate(rows):
        if at[:10] not in FULL: continue
        n += 1
        if st is not None: tr.append(st)
        if st is not None and st > 100:
            over[min(int(st) // 50 * 50, 500)] += 1; ages.append(a); kind["first" if i == 0 else "later"] += 1
            nb["newBuyerShare5m known" if nbs is not None else "unknown"] += 1
tot = sum(over.values())
print(f"decisions {n}; shapeTrades > 100: {tot} ({100*tot/n:.1f}%)  first/later {dict(kind)}  {dict(nb)}")
print("shapeTrades buckets (>100):", sorted(over.items()))
ages = sorted(x for x in ages if x is not None)
print("age at decision of those pages p25/p50/p75/p90:", [ages[int(q*len(ages))] for q in (0.25, 0.5, 0.75, 0.9)])
tr.sort(); print("shapeTrades all decisions p50/p75/p90/p95/p99:", [tr[int(q*len(tr))] for q in (0.5,0.75,0.9,0.95,0.99)])
print("shapeTrades exactly 95-100:", sum(1 for x in tr if 95 <= x <= 100), " 101-110:", sum(1 for x in tr if 101 <= x <= 110))
