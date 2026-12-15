#!/usr/bin/env python3
"""Helius credits per UTC day beside decided and alerted coins (aggregates only).
Usage: python3 -I normalized_baseline.py <helius.json> <outcomes.jsonl.gz> <alerts.jsonl.gz> [tokensage_daily_credits]"""
import gzip, json, sys
from collections import defaultdict
h = json.load(open(sys.argv[1])); ix = {c: i for i, c in enumerate(h["columns"])}
cred = defaultdict(float)
for r in h["rows"]:
    cred[r[ix["t"]][:10]] += r[ix["credits"]]
dec = defaultdict(set)
for line in gzip.open(sys.argv[2], "rt"):
    r = json.loads(line)
    if r.get("sampleKind") == "event":
        dec[(r.get("anchorAt") or "")[:10]].add(r.get("tokenId"))
alc = defaultdict(set); ale = defaultdict(set)
for line in gzip.open(sys.argv[3], "rt"):
    r = json.loads(line)
    alc[r["createdAt"][:10]].add(r.get("tokenId")); ale[r["createdAt"][:10]].add(r.get("candidateOutcomeId"))
full = ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-13", "2026-12-14"]
print("| Day | Credits (TS meter) | Decided coins | Alerted coins | Alert events | Credits / decided coin | Credits / alerted coin |")
print("|---|---:|---:|---:|---:|---:|---:|")
tc = td = ta = 0
for d in full + ["2026-12-12"]:
    c, n, a, e = cred[d], len(dec[d]), len(alc[d]), len(ale[d])
    note = " (credits out 04:30-15:19)" if d == "2026-12-12" else ""
    print(f"| {d}{note} | {c:,.0f} | {n:,} | {a:,} | {e:,} | {c/n:,.0f} | {c/a:,.0f} |")
    if d in full:
        tc += c; td += n; ta += a
k = len(full)
print(f"| Mean of 6 full days | {tc/k:,.0f} | {td/k:,.0f} | {ta/k:,.0f} | | {tc/td:,.0f} | {tc/ta:,.0f} |")
