#!/usr/bin/env python3
"""Decision (event) rows with a TokenSage read whose read had no launch time (lineage kind
"unknown" -> nsLineageOriginal null, narrativeFeatures.ts:1088-1131), by window, overall and among
basic-depth reads; and rows whose lineage original's curve did not reach the model
(nsOriginalAgeMin present, nsOriginalCurveProgress null). Wilson 95% intervals. Aggregates only.
Usage: python3 -I created_at_windows.py <outcomes_21d.jsonl.gz>"""
import gzip, json, sys, math
from collections import defaultdict
def wilson(k, n, z=1.96):
    if n == 0: return float('nan'), float('nan')
    p = k/n; d = 1+z*z/n; c = p + z*z/(2*n); h = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n)); return (c-h)/d, (c+h)/d
W = {
    'pre_v1 11-28..12-01 (getTransaction errors ~0/day)': {'2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01'},
    'onset 12-02..12-05 (errors ~340/day)': {'2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'},
    'mean window 12-08..12-14 excl 12-12': {'2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-13', '2026-12-14'},
    '12-14': {'2026-12-14'},
}
s = defaultdict(lambda: defaultdict(int)); days = defaultdict(set)
for line in gzip.open(sys.argv[1], 'rt'):
    r = json.loads(line)
    if r.get('sampleKind') != 'event': continue
    f = r.get('features') or {}
    if f.get('nsRead') != 1: continue
    d = (r.get('anchorAt') or '')[:10]
    for name, ds in W.items():
        if d not in ds: continue
        days[name].add(d); x = s[name]
        unk = f.get('nsLineageOriginal') is None; basic = f.get('nsDepthFull') != 1
        x['rows'] += 1; x['unknown'] += unk; x['basic'] += basic; x['unknown_basic'] += unk and basic
        x['orig_age'] += f.get('nsOriginalAgeMin') is not None
        x['orig_age_no_curve'] += f.get('nsOriginalAgeMin') is not None and f.get('nsOriginalCurveProgress') is None
for name, x in s.items():
    nd = len(days[name]); print(f"== {name} ({nd} days)")
    for k, n in (('unknown', 'rows'), ('unknown_basic', 'basic'), ('orig_age_no_curve', 'rows')):
        lo, hi = wilson(x[k], x[n])
        print(f"  {k}/{n}: {x[k]}/{x[n]} = {x[k]/x[n]:.3f} [{lo:.3f}, {hi:.3f}]  per day {x[k]/nd:.1f}")
