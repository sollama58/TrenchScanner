#!/usr/bin/env python3
"""Decision (event) rows with a TokenSage read, 12-08..12-14 excl. 12-12: how often the copied
original's curve (copy_of[].original_market, read by curves_now, resolver.py:563-650) was already
complete (nsOriginalGraduated == 1) - a terminal state a re-read cannot change - and the curve
progress mix. Wilson 95%. Aggregates only. Usage: python3 -I original_graduated.py <outcomes.jsonl.gz>"""
import gzip, json, sys, math
from collections import Counter
def wilson(k, n, z=1.96):
    p = k/n; d = 1+z*z/n; c = p + z*z/(2*n); h = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n)); return (c-h)/d, (c+h)/d
days = {f"2026-12-{d:02d}" for d in (8, 9, 10, 11, 13, 14)}
n = 0; c = Counter()
for line in gzip.open(sys.argv[1], 'rt'):
    r = json.loads(line)
    if r.get('sampleKind') != 'event' or (r.get('anchorAt') or '')[:10] not in days: continue
    f = r.get('features') or {}
    if f.get('nsRead') != 1: continue
    n += 1
    g = f.get('nsOriginalGraduated'); p = f.get('nsOriginalCurveProgress')
    if g is None: c['no_curve'] += 1
    elif g == 1: c['graduated'] += 1
    else:
        c['live'] += 1
        if p is not None and p < 0.05: c['live_lt5pct'] += 1
print('rows', n)
for k, v in sorted(c.items()):
    lo, hi = wilson(v, n); print(f"{k}: {v} ({v/n:.1%} [{lo:.1%}, {hi:.1%}])")
cur = c['graduated'] + c['live']
lo, hi = wilson(c['graduated'], cur); print(f"graduated among rows with a curve: {c['graduated']}/{cur} = {c['graduated']/cur:.1%} [{lo:.1%}, {hi:.1%}]")
