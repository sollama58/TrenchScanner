#!/usr/bin/env python3
"""When called coins peak after the anchor (runPeakMinutes), by tape kind (from stop-caused rows) and for
every called event row that hit 2x in the hour: where in the 30-minute window profit-taking sells fall.
Usage: python3 -I peak_timing.py <outcomes_21d.jsonl.gz>  Aggregates only."""
import gzip, json, sys
from collections import defaultdict
v = defaultdict(list)
with gzip.open(sys.argv[1], "rt") as fh:
    for line in fh:
        r = json.loads(line)
        if r["sampleKind"] != "event" or not r.get("seatCalls"):
            continue
        m = r.get("runPeakMinutes")
        if m is None:
            continue
        sc = r.get("stopCause")
        if sc: v["stopped, tape " + sc["tape"]].append(m)
        if r.get("hit2xIn1h"): v["called, hit 2x in 1h"].append(m)
        v["called, all"].append(m)
def q(xs, p):
    xs = sorted(xs); return xs[int(p*(len(xs)-1))]
for k, xs in v.items():
    w = sum(1 for x in xs if x <= 30) / len(xs)
    print(f"{k}: n={len(xs)} peak min after anchor p10/25/50/75/90 = " + "/".join(f"{q(xs,p):.1f}" for p in (.1,.25,.5,.75,.9)) + f"; within 30 min {100*w:.1f}%")
