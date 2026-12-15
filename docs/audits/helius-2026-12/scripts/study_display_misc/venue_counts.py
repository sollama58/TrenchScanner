"""Counts of mktSource / graduated / ageSource on outcome rows (aggregates only)."""
import json, gzip, collections, sys
P = "/tmp/claude-0/s/807032852421/scratchpad/audit/exports/outcomes_21d.jsonl.gz"
c = collections.Counter(); g = collections.Counter(); kinds = collections.Counter()
srcgrad = collections.Counter()
for line in gzip.open(P, "rt"):
    r = json.loads(line)
    f = r.get("features") or {}
    k = r.get("sampleKind")
    kinds[k] += 1
    c[(k, f.get("mktSource"))] += 1
    g[(k, f.get("graduated"))] += 1
    if k == "event":
        srcgrad[(f.get("mktSource"), f.get("graduated"))] += 1
print(kinds)
for k, v in sorted(c.items(), key=lambda kv: (str(kv[0][0]), -kv[1])): print("mktSource", k, v)
for k, v in sorted(g.items(), key=lambda kv: (str(kv[0][0]), -kv[1])): print("graduated", k, v)
for k, v in sorted(srcgrad.items(), key=lambda kv: -kv[1]): print("event src x grad", k, v)
