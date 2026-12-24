"""7-day guardrails: before = 12-08..12-14 without 12-12, after = 12-16..12-22 (UTC days). Aggregates only.
Usage: guard7.py <outcomes.jsonl.gz> <alerts.jsonl.gz>"""
import gzip, json, math, sys, statistics as st
from collections import defaultdict
BEFORE = {f"2026-12-{d:02d}" for d in (8, 9, 10, 11, 13, 14)}
AFTER = {f"2026-12-{d:02d}" for d in range(16, 23)}
def side(day): return "before" if day in BEFORE else "after" if day in AFTER else None
def wilson(k, n, z=1.96):
    if n == 0: return (0, 0)
    p = k/n; d = 1+z*z/n; c = p+z*z/(2*n); h = z*math.sqrt(p*(1-p)/n+z*z/(4*n*n)); return ((c-h)/d, (c+h)/d)
def q(v, p): v = sorted(v); return v[min(len(v)-1, int(p*len(v)))] if v else None
decided = defaultdict(set); rows = {"before": [], "after": []}
for line in gzip.open(sys.argv[1], "rt"):
    r = json.loads(line)
    if r.get("sampleKind") != "event": continue
    day = (r.get("anchorAt") or "")[:10]; s = side(day)
    decided[day].add(r["tokenId"])
    if s: rows[s].append(r["features"] or {})
print("decided coins a day:", {d[5:]: len(v) for d, v in sorted(decided.items()) if d >= "2026-12-08"})
for k in ("shapeAgeSec", "minutesSinceFirstInBand", "freshQuoteAgeSec", "curveCoveredSec"):
    out = []
    for s in ("before", "after"):
        v = [f[k] for f in rows[s] if isinstance(f.get(k), (int, float))]
        out.append(f"{s}: n={len(v)} median {st.median(v):.2f} p90 {q(v, .9):.2f}" if v else f"{s}: none")
    print(k, " | ".join(out))
v = {s: [f["shapeAgeSec"] for f in rows[s] if isinstance(f.get("shapeAgeSec"), (int, float))] for s in rows}
for s in rows:
    n = len(v[s]); k = sum(1 for x in v[s] if x < 180); a, b = wilson(k, n)
    print(f"live tape under 3 min {s}: {k/n:.1%} [{a:.1%}, {b:.1%}] n={n}")
keys = set()
for s in rows:
    for f in rows[s]: keys.update(f.keys())
moves = []
for k in keys:
    fb = sum(1 for f in rows["before"] if f.get(k) is not None) / len(rows["before"])
    fa = sum(1 for f in rows["after"] if f.get(k) is not None) / len(rows["after"])
    if abs(fa - fb) >= 0.05: moves.append((fa - fb, k, fb, fa))
print(f"decision rows: before {len(rows['before'])} ({len(rows['before'])/6:.0f}/day), after {len(rows['after'])} ({len(rows['after'])/7:.0f}/day)")
print("inputs whose fill moved 5+ points:")
for d, k, fb, fa in sorted(moves): print(f"  {k}: {fb:.1%} -> {fa:.1%} ({d*100:+.1f})")
alerts = [json.loads(l) for l in gzip.open(sys.argv[2], "rt")]
for s, days in (("before", BEFORE), ("after", AFTER)):
    coins, g, dd = set(), {}, {}
    for r in alerts:
        day = r["createdAt"][:10]
        if day not in days: continue
        coins.add(r["tokenId"])
        if r.get("hit2xIn15m") is not None: g.setdefault(r["tokenId"], r["hit2xIn15m"])
        if r.get("maxDrawdown1hPct") is not None: dd.setdefault(r["tokenId"], r["maxDrawdown1hPct"])
    n = len(g); k = sum(g.values()); a, b = wilson(k, n); m = len(dd); rk = sum(1 for x in dd.values() if x <= -80); ra, rb = wilson(rk, m)
    print(f"alerts {s}: coins {len(coins)} ({len(coins)/len(days):.1f}/day); 2x in 15 min {k/n:.1%} [{a:.1%}, {b:.1%}] n={n}; rug proxy {rk/m:.1%} [{ra:.1%}, {rb:.1%}] n={m}")
