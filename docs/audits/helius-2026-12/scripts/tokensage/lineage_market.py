#!/usr/bin/env python3
"""On decision (event) rows with a TokenSage read, 12-08..12-14 excl. 12-12: how often the read
names a lineage original / copied coin (inputs of curves_now, analyzer.py:2464-2471) and how often
the original's curve reached the model (nsOriginalCurveProgress). Aggregates only.
Usage: python3 -I lineage_market.py <outcomes.jsonl.gz>"""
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
    orig = f.get('nsLineageOriginal')
    if orig is not None and orig == 0: c['lineage_not_original'] += 1
    if f.get('nsOriginalAgeMin') is not None: c['originalAge_present'] += 1
    if f.get('nsOriginalCurveProgress') is not None: c['originalCurve_present'] += 1
    if f.get('nsOriginalGraduated') is not None: c['originalGraduated_present'] += 1
    if (f.get('nsCopycat') or 0) > 0: c['copycat_pos'] += 1
    if f.get('nsCopycat') is not None: c['copycat_present'] += 1
    if f.get('nsDepthFull') == 1: c['full'] += 1
print('rows', n)
for k, v in sorted(c.items()):
    lo, hi = wilson(v, n); print(f"{k}: {v} ({v/n:.1%}, 95% [{lo:.1%}, {hi:.1%}])")
