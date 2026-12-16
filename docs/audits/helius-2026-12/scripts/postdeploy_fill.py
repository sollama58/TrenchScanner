#!/usr/bin/env python3
"""Input fill rates on decision ("event") rows before vs after the 2026-12-15 23:30 UTC deploy, and
decision volume per hour. Aggregates only. Usage: postdeploy_fill.py <outcomes.jsonl.gz>"""
import gzip, json, sys
from collections import defaultdict
CUT = "2026-12-15T23:30"
START = "2026-12-14T00:00"  # before window: 12-14 00:00 .. 12-15 23:30
rows = {"before": [], "after": []}
for line in gzip.open(sys.argv[1], "rt"):
    r = json.loads(line)
    if r.get("sampleKind") != "event": continue
    t = r.get("anchorAt") or ""
    if t < START: continue
    rows["after" if t >= CUT else "before"].append(r)
def hours(rs):
    ts = sorted(r["anchorAt"] for r in rs)
    from datetime import datetime
    f = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
    return (f(ts[-1]) - f(ts[0])).total_seconds() / 3600 if len(ts) > 1 else 0
for k, rs in rows.items():
    print(f"{k}: {len(rs)} decision rows over {hours(rs):.1f} h ({len(rs)/max(hours(rs),1e-9):.1f} an hour)")
fill = {}
for k, rs in rows.items():
    c = defaultdict(int)
    for r in rs:
        for f, v in (r.get("features") or {}).items():
            if v is not None: c[f] += 1
    fill[k] = {f: n / len(rs) for f, n in c.items()}
keys = set(fill["before"]) | set(fill["after"])
moves = sorted(((fill["after"].get(f, 0) - fill["before"].get(f, 0)), f) for f in keys)
print("\nInputs whose fill moved by 5 points or more (before -> after):")
for d, f in moves:
    if abs(d) >= 0.05:
        print(f"  {f}: {fill['before'].get(f,0):.1%} -> {fill['after'].get(f,0):.1%}")
