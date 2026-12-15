#!/usr/bin/env python3
"""Age at the decision (minutes since launch) of called coins by tape kind, from stop-caused rows; and
the share of partial stop causes with sellers, with Wilson 95%.
Usage: python3 -I partial_ages.py <outcomes_21d.jsonl.gz>  Aggregates only."""
import gzip, json, sys, math
from collections import defaultdict
def wilson(k, n, z=1.96):
    p = k/n; d = 1+z*z/n; c = (p+z*z/(2*n))/d; h = z*math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d
    return 100*(c-h), 100*(c+h)
ages = defaultdict(list); sell = defaultdict(lambda: [0, 0])
with gzip.open(sys.argv[1], "rt") as fh:
    for line in fh:
        r = json.loads(line)
        sc = r.get("stopCause")
        if not sc or r["sampleKind"] != "event":
            continue
        f = r.get("features") or {}
        a = f.get("launchAgeMinutes") if f.get("launchAgeMinutes") is not None else f.get("ageMinutes")
        if a is not None: ages[sc["tape"]].append(a)
        sell[sc["tape"]][1] += 1
        if sc.get("sellers"): sell[sc["tape"]][0] += 1
def q(xs, p):
    xs = sorted(xs); return xs[int(p*(len(xs)-1))]
for k, v in ages.items():
    print(f"{k}: n={len(v)} age at decision (min) p10/25/50/75/90 = " + "/".join(f"{q(v,p):.1f}" for p in (.1,.25,.5,.75,.9)))
for k, (s, n) in sell.items():
    lo, hi = wilson(s, n); print(f"{k}: stop causes with sellers {s}/{n} = {100*s/n:.1f}% [{lo:.1f}-{hi:.1f}]")
