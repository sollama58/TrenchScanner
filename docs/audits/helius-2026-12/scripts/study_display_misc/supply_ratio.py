"""Implied supply = anchorMcapUsd / anchorPriceUsd on outcome rows (aggregates only).
How many rows sit off Pump.fun's launch billion (a burn before the reading), and how often the
implied supply of one coin changes between two of its rows a short time apart."""
import json, gzip, collections, math
P = "/tmp/claude-0/s/807032852421/scratchpad/audit/exports/outcomes_21d.jsonl.gz"
B = 1e9
rows = []
for line in gzip.open(P, "rt"):
    r = json.loads(line)
    p, m = r.get("anchorPriceUsd"), r.get("anchorMcapUsd")
    if not p or not m or p <= 0 or m <= 0: continue
    f = r.get("features") or {}
    rows.append((r["tokenId"], r["anchorAt"], r["sampleKind"], m / p, f.get("mktSource"), f.get("graduated")))
print("rows with anchor price and cap:", len(rows))
def bucket(s):
    x = s / B
    if abs(x - 1) <= 0.001: return "1B (+-0.1%)"
    if x < 1 and x >= 0.99: return "0.99-0.999B"
    if x < 0.99 and x >= 0.9: return "0.90-0.99B"
    if x < 0.9 and x >= 0.5: return "0.5-0.9B"
    if x < 0.5: return "<0.5B"
    if x > 1.001 and x <= 1.05: return "1.001-1.05B"
    return ">1.05B"
for kind in ("event", "match"):
    c = collections.Counter(bucket(s) for t, a, k, s, src, g in rows if k == kind)
    n = sum(c.values())
    print(kind, n, {k: f"{v} ({100*v/n:.1f}%)" for k, v in c.most_common()})
    for src in (1, 2, 3, 4):
        cs = collections.Counter(bucket(s) for t, a, k, s, s2, g in rows if k == kind and s2 == src)
        ns = sum(cs.values())
        if ns: print("  mktSource", src, ns, {k: f"{v} ({100*v/ns:.1f}%)" for k, v in cs.most_common(4)})
# Within-coin changes between consecutive readings, by gap.
from datetime import datetime
def ts(a): return datetime.fromisoformat(a.replace("Z", "+00:00")).timestamp()
byTok = collections.defaultdict(list)
for t, a, k, s, src, g in rows: byTok[t].append((ts(a), s, src))
gaps = collections.defaultdict(lambda: [0, 0])  # gap bucket -> [pairs, changed]
for t, v in byTok.items():
    v.sort()
    for (a1, s1, src1), (a2, s2, src2) in zip(v, v[1:]):
        d = (a2 - a1) / 60
        if d <= 0: continue
        if src1 == 4 or src2 == 4: continue
        b = "<=5m" if d <= 5 else "5-15m" if d <= 15 else "15-60m" if d <= 60 else ">60m"
        gaps[b][0] += 1
        if abs(s2 / s1 - 1) > 0.002: gaps[b][1] += 1
def wilson(k, n, z=1.96):
    if n == 0: return (0, 0)
    p = k / n; d = 1 + z*z/n; c = p + z*z/(2*n); h = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n))
    return ((c - h)/d, (c + h)/d)
for b in ("<=5m", "5-15m", "15-60m", ">60m"):
    n, k = gaps[b]
    lo, hi = wilson(k, n)
    print(f"consecutive rows gap {b}: pairs {n}, implied supply changed >0.2%: {k} ({100*k/max(n,1):.2f}%, 95% {100*lo:.2f}-{100*hi:.2f}%)")

# Size of the change among changed pairs within 60 minutes (delta = earlier/later - 1: a stale reading's error).
deltas = []
for t, v in byTok.items():
    for (a1, s1, src1), (a2, s2, src2) in zip(v, v[1:]):
        d = (a2 - a1) / 60
        if d <= 0 or d > 60 or src1 == 4 or src2 == 4: continue
        if abs(s2 / s1 - 1) > 0.002: deltas.append(s1 / s2 - 1)
import statistics
ad = sorted(abs(x) for x in deltas)
if ad:
    q = lambda p: ad[min(len(ad) - 1, int(p * len(ad)))]
    print(f"changed pairs <=60m: n={len(ad)}, |delta| median {100*q(0.5):.2f}%, p90 {100*q(0.9):.2f}%, max {100*ad[-1]:.1f}%; share positive (stale reads high) {sum(1 for x in deltas if x>0)/len(deltas):.2f}")
import json as _j
_j.dump(deltas, open("/tmp/claude-0/s/807032852421/scratchpad/audit/scripts/study_display_misc/supply_deltas.json", "w"))
