#!/usr/bin/env python3
"""Per-day counts from the outcomes and alerts exports (aggregates only).
Usage: python3 -I export_counts.py <outcomes.jsonl.gz> <alerts.jsonl.gz>"""
import gzip, json, sys
from collections import Counter, defaultdict
oc = Counter(); otok = defaultdict(set); fin = Counter()
for line in gzip.open(sys.argv[1], "rt"):
    r = json.loads(line)
    day = (r.get("anchorAt") or "")[:10]
    oc[(day, r.get("sampleKind"))] += 1
    otok[(day, r.get("sampleKind"))].add(r.get("tokenId"))
al = Counter(); aev = defaultdict(set); atok = defaultdict(set); win = defaultdict(set); fin_ev = defaultdict(set)
for line in gzip.open(sys.argv[2], "rt"):
    r = json.loads(line)
    day = r["createdAt"][:10]
    al[day] += 1
    aev[day].add(r.get("candidateOutcomeId"))
    atok[day].add(r.get("tokenId"))
days = sorted({d for d, _ in oc} | set(al))
kinds = sorted({k for _, k in oc if k})
print("| Day | " + " | ".join(f"{k} rows (coins)" for k in kinds) + " | alert rows | alert events | alerted coins |")
print("|---|" + "---:|" * (len(kinds) + 3))
for d in days:
    print(f"| {d} | " + " | ".join(f"{oc[(d,k)]:,} ({len(otok[(d,k)]):,})" for k in kinds)
          + f" | {al[d]:,} | {len(aev[d]):,} | {len(atok[d]):,} |")
