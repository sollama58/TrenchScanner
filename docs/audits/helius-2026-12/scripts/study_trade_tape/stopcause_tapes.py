#!/usr/bin/env python3
"""Stop causes by tape kind (done vs partial) on the outcomes export: how many stopped rows got a cause,
sellers found, the stop's minutes after the anchor, and features at the decision that mark a busy coin.
Usage: python3 -I stopcause_tapes.py <outcomes_21d.jsonl.gz>
Aggregates only."""
import gzip, json, sys, statistics as st
from collections import defaultdict
rows = defaultdict(list)
n_event = 0; stopped_event = 0
by_kind = defaultdict(int)
with gzip.open(sys.argv[1], "rt") as fh:
    for line in fh:
        r = json.loads(line)
        sc = r.get("stopCause")
        if r["sampleKind"] == "event":
            n_event += 1
            if r.get("stoppedAt"):
                stopped_event += 1
        if not sc:
            continue
        by_kind[(r["sampleKind"], sc.get("tape"))] += 1
        f = r.get("features") or {}
        from datetime import datetime
        a = datetime.fromisoformat(r["anchorAt"].replace("Z", "+00:00"))
        s = datetime.fromisoformat(r["stoppedAt"].replace("Z", "+00:00")) if r.get("stoppedAt") else None
        mins = (s - a).total_seconds() / 60 if s else None
        rows[sc.get("tape")].append(dict(sellers=sc.get("sellers"), sol=sc.get("soldSol"), mins=mins,
                                         tpm=f.get("tradesPerMin5m"), h2=r.get("hit2xIn1h"), lead=sc.get("lead"),
                                         day=r["anchorAt"][:10]))
print("event rows", n_event, "stopped event rows", stopped_event)
print("stopCause rows by (sampleKind, tape):", dict(by_kind))
def q(xs, p):
    xs = sorted(x for x in xs if x is not None)
    return xs[int(p * (len(xs) - 1))] if xs else None
for k, v in rows.items():
    print(f"tape={k}: n={len(v)} sellers p10/50/90={q([x['sellers'] for x in v],.1)}/{q([x['sellers'] for x in v],.5)}/{q([x['sellers'] for x in v],.9)}"
          f" zero-seller share={sum(1 for x in v if not x['sellers'])/len(v):.3f}"
          f" stop min after anchor p10/50/90={q([x['mins'] for x in v],.1):.1f}/{q([x['mins'] for x in v],.5):.1f}/{q([x['mins'] for x in v],.9):.1f}"
          f" tradesPerMin5m p10/50/90={q([x['tpm'] for x in v],.1)}/{q([x['tpm'] for x in v],.5)}/{q([x['tpm'] for x in v],.9)}"
          f" hit2xIn1h={sum(1 for x in v if x['h2'])/len(v):.3f}")
    leads = defaultdict(int)
    for x in v: leads[x["lead"]] += 1
    print("   lead:", dict(leads))
