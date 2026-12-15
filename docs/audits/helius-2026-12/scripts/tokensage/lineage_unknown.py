#!/usr/bin/env python3
"""Share of decision (event) outcome rows whose TokenSage read had no launch time:
nsRead == 1 and nsLineageOriginal is null (TrenchScanner maps lineage kind "unknown" = no
launch time to null, narrativeFeatures.ts:1088-1131). Also nsDepthFull split and distinct coins.
Aggregates only. Usage: python3 -I lineage_unknown.py <outcomes_21d.jsonl.gz>"""
import gzip, json, sys, math
from collections import defaultdict
def wilson(k, n, z=1.96):
    if n == 0: return (float('nan'),)*2
    p = k/n; d = 1+z*z/n; c = p + z*z/(2*n); h = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n))
    return ((c-h)/d, (c+h)/d)
by = defaultdict(lambda: defaultdict(int)); coins = defaultdict(lambda: defaultdict(set))
for line in gzip.open(sys.argv[1], 'rt'):
    r = json.loads(line)
    if r.get('sampleKind') != 'event': continue
    day = (r.get('anchorAt') or '')[:10]; f = r.get('features') or {}
    if f.get('nsRead') != 1: by[day]['noread'] += 1; continue
    by[day]['read'] += 1
    unk = f.get('nsLineageOriginal') is None
    by[day]['unknown'] += unk
    full = f.get('nsDepthFull') == 1
    by[day]['full'] += full
    by[day]['unknown_full'] += unk and full
    by[day]['unknown_basic'] += unk and not full
    coins[day]['all'].add(r['mintAddress'])
    if unk: coins[day]['unknown'].add(r['mintAddress'])
tot = defaultdict(int)
print('day | event rows read | lineage unknown | share | of which full | coins | coins unknown')
for d in sorted(by):
    b = by[d]
    for k, v in b.items(): tot[k] += v
    print(d, b['read'], b['unknown'], f"{b['unknown']/max(1,b['read']):.3f}", b['unknown_full'], len(coins[d]['all']), len(coins[d]['unknown']))
lo, hi = wilson(tot['unknown'], tot['read'])
print('total', tot['read'], tot['unknown'], f"{tot['unknown']/tot['read']:.3f} [{lo:.3f},{hi:.3f}]", 'full', tot['unknown_full'], 'basic', tot['unknown_basic'], 'noread', tot['noread'])
