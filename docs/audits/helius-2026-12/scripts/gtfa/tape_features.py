#!/usr/bin/env python3
"""Live-tape page facts at decisions (sampleKind 'event'), 2026-12-08..12-14 excl 12-12, from outcomes export.
shapeAgeSec present = a live page under 5 min old; shapeWholeHistory = the page was the coin's whole history;
shapeTrades = trades on the page. Wilson 95% intervals. Usage: python3 -I tape_features.py <outcomes.jsonl.gz>"""
import gzip, json, sys, math
from collections import Counter, defaultdict
def wilson(k, n, z=1.96):
    if n == 0: return (float('nan'),)*3
    p = k/n; d = 1 + z*z/n; c = p + z*z/(2*n); h = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n))
    return p, (c-h)/d, (c+h)/d
days = {"2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"}
n = 0; has_shape = 0; whole = 0; whole_known = 0; trades = []; ages = []; rbr = 0; rbr_known = 0
b0_known = 0; mixc = 0; mixc_known = 0
tokens = set(); whole_tokens = set()
for line in gzip.open(sys.argv[1], "rt"):
    r = json.loads(line)
    if r.get("sampleKind") != "event" or r["anchorAt"][:10] not in days: continue
    f = r.get("features") or {}
    n += 1; tokens.add(r["tokenId"])
    a = f.get("shapeAgeSec")
    if a is not None:
        has_shape += 1; ages.append(a)
    w = f.get("shapeWholeHistory")
    if w is not None:
        whole_known += 1
        if w in (True, 1): whole += 1; whole_tokens.add(r["tokenId"])
    t = f.get("shapeTrades")
    if t is not None: trades.append(t)
    if f.get("recentBuyersRead") is not None:
        rbr_known += 1
    if f.get("blockZeroHeldPct") is not None: b0_known += 1
print(f"event rows {n}, distinct coins {len(tokens)}")
p, lo, hi = wilson(has_shape, n); print(f"live page (shapeAgeSec set): {has_shape}/{n} = {p:.3f} [{lo:.3f},{hi:.3f}]")
p, lo, hi = wilson(whole, whole_known); print(f"page = whole history: {whole}/{whole_known} = {p:.3f} [{lo:.3f},{hi:.3f}] ; coins {len(whole_tokens)}")
p, lo, hi = wilson(b0_known, n); print(f"blockZeroHeldPct known: {b0_known}/{n} = {p:.3f} [{lo:.3f},{hi:.3f}]")
p, lo, hi = wilson(rbr_known, n); print(f"recentBuyersRead set: {rbr_known}/{n} = {p:.3f}")
def q(xs, ps=(0.1,0.25,0.5,0.75,0.9)):
    xs = sorted(xs); return [xs[min(len(xs)-1, int(pp*len(xs)))] for pp in ps] if xs else []
print("shapeAgeSec quantiles p10,25,50,75,90:", q(ages))
print("shapeTrades quantiles:", q(trades), "n", len(trades))
c = Counter(min(int(x)//100*100, 500) for x in trades); print("shapeTrades buckets:", sorted(c.items()))
