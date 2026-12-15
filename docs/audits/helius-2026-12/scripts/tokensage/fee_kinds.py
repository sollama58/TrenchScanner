#!/usr/bin/env python3
"""Fee-destination mix on decision (event) rows with a TokenSage read, 12-08..12-14 (excl. 12-12):
how often the read's coin pays a GitHub or charity PDA (recipients TokenSage re-reads on every
analysis, fees.py:567-591). Aggregates only. Usage: python3 -I fee_kinds.py <outcomes.jsonl.gz>"""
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
    for k in ('nsFeeToGithub', 'nsFeeToCharity', 'nsFeeToHolders', 'nsFeeToWallet', 'nsFeeRedirected', 'nsFeeMutable'):
        if f.get(k) == 1: c[k] += 1
        if f.get(k) is None: c[k + '_null'] += 1
    if f.get('nsFeeToGithub') == 1 or f.get('nsFeeToCharity') == 1: c['github_or_charity'] += 1
print('rows', n)
for k, v in sorted(c.items()):
    lo, hi = wilson(v, n); print(f"{k}: {v} ({v/n:.3%}, 95% [{lo:.3%}, {hi:.3%}])")
