#!/usr/bin/env python3
"""Page age at decision, from the outcomes export (event rows).

shapeAgeSec = the live page's age at the decision when the page is <= 5 min old (liveTape.ts:603-612);
null when there is no page or it is older than 5 min. recentBuyersRead (and the other liveTapeBooks inputs)
need a page <= 15 min old (livePageOf, liveTape.ts:431-434). So:
  shapeAgeSec set                   -> page age known (0-300 s)
  shapeAgeSec null, recentBuyersRead set -> page 5-15 min old (or a backfill; see model_value 6.3)
  both null                          -> no page <= 15 min (or no wallet book)
Usage: python3 -I page_age.py <outcomes.jsonl.gz>
"""
import gzip, json, sys, math
from collections import defaultdict, Counter

def wilson(k, n, z=1.96):
    if n == 0: return (float('nan'),)*3
    p = k/n; d = 1 + z*z/n; c = p + z*z/(2*n); h = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n))
    return p, (c-h)/d, (c+h)/d

def q(xs, ps):
    xs = sorted(xs)
    return [xs[min(len(xs)-1, int(p*len(xs)))] for p in ps] if xs else []

FULL = {"2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"}
byday = defaultdict(lambda: Counter())
ages_all = []
ages_by_day = defaultdict(list)
rank_rows = defaultdict(list)   # token -> [(anchorAt, age, rbr)]
hour = defaultdict(lambda: Counter())
for line in gzip.open(sys.argv[1], "rt"):
    r = json.loads(line)
    if r.get("sampleKind") != "event": continue
    d = r["anchorAt"][:10]
    f = r.get("features") or {}
    a = f.get("shapeAgeSec")
    rbr = f.get("recentBuyersRead")
    flow = f.get("uniqueBuyers5m")
    c = byday[d]
    c["n"] += 1
    if a is not None:
        c["shape"] += 1; ages_by_day[d].append(a)
        if d in FULL: ages_all.append(a)
        if a <= 180: c["le180"] += 1
        if a <= 60: c["le60"] += 1
        if a <= 30: c["le30"] += 1
    elif rbr is not None:
        c["p5to15"] += 1
    else:
        c["none"] += 1
    if flow is not None: c["flow"] += 1
    rank_rows[r["tokenId"]].append((r["anchorAt"], a, rbr))
    if d in FULL:
        h = int(r["anchorAt"][11:13])
        hc = hour[h]; hc["n"] += 1
        if a is not None:
            hc["shape"] += 1
            if a <= 180: hc["le180"] += 1

print("day | event rows | page<=5m (shapeAgeSec) | page<=3m | page<=60s | page 5-15m | no page | 5m flow set | age p25/p50/p75/p90 (s, pages<=5m)")
for d in sorted(byday):
    if d < "2026-11-29": continue
    c = byday[d]; n = c["n"]
    qq = q(ages_by_day[d], (0.25, 0.5, 0.75, 0.9))
    print(f"{d} | {n} | {100*c['shape']/n:.1f}% | {100*c['le180']/n:.1f}% | {100*c['le60']/n:.1f}% | {100*c['p5to15']/n:.1f}% | {100*c['none']/n:.1f}% | {100*c['flow']/n:.1f}% | {qq}")

tot = Counter()
for d in FULL:
    tot.update(byday[d])
n = tot["n"]
print("\n6 full days (12-08..12-14 excl 12-12): n", n)
for k in ("shape", "le180", "le60", "le30", "p5to15", "none", "flow"):
    p, lo, hi = wilson(tot[k], n); print(f"  {k}: {tot[k]} = {100*p:.1f}% [{100*lo:.1f}, {100*hi:.1f}]")
print("  age quantiles p10..p90 (pages<=5m):", q(ages_all, (0.1,0.25,0.5,0.75,0.9,0.95)))
hist = Counter(min(int(a)//30*30, 300) for a in ages_all)
print("  age histogram (30 s bins):", sorted(hist.items()))
# Ages as share of ALL decisions, counting 5-15 min as 'over 5 min' and no page as 'none'
# decision rank within token
first = Counter(); later = Counter()
for t, rows in rank_rows.items():
    rows.sort()
    for i, (at, a, rbr) in enumerate(rows):
        if at[:10] not in FULL: continue
        c = first if i == 0 else later
        c["n"] += 1
        if a is not None:
            c["shape"] += 1
            if a <= 180: c["le180"] += 1
        elif rbr is not None: c["p5to15"] += 1
        else: c["none"] += 1
for name, c in (("first decision of the coin", first), ("later decisions", later)):
    n = c["n"]
    print(f"{name}: n {n}; page<=5m {100*c['shape']/n:.1f}%; <=3m {100*c['le180']/n:.1f}%; 5-15m {100*c['p5to15']/n:.1f}%; none {100*c['none']/n:.1f}%")
print("\nhour (UTC) | rows | page<=5m | page<=3m")
for h in sorted(hour):
    c = hour[h]; n = c["n"]
    print(f"{h:02d} | {n} | {100*c['shape']/n:.1f}% | {100*c['le180']/n:.1f}%")
