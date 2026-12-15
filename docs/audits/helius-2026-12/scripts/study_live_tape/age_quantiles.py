#!/usr/bin/env python3
"""Median and p90 of the page age at decision over ALL decisions (no page <= 5 min counted as older than 5 min),
6 full days. Usage: python3 -I age_quantiles.py <outcomes.jsonl.gz>"""
import gzip, json, sys
FULL = {"2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"}
v = []
for line in gzip.open(sys.argv[1], "rt"):
    r = json.loads(line)
    if r.get("sampleKind") != "event" or r["anchorAt"][:10] not in FULL: continue
    a = (r.get("features") or {}).get("shapeAgeSec")
    v.append(a if a is not None else 10**9)
v.sort(); n = len(v)
q = lambda p: v[int(p * n)]
print(f"n {n}; median {q(0.5)} s; p75 {q(0.75)} s; p90 {q(0.9) if q(0.9) < 10**9 else '>300 s (no page <= 5 min)'}; p89 {q(0.89)}")
