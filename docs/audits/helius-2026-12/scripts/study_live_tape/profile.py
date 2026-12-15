#!/usr/bin/env python3
"""Mean first decisions (event rows that are a coin's first) per UTC hour over the 6 full days, for the simulator.
Writes profile.json. Usage: python3 -I profile.py <outcomes.jsonl.gz>"""
import gzip, json, sys
from collections import defaultdict, Counter
FULL = ["2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"]
tok = defaultdict(list)
for line in gzip.open(sys.argv[1], "rt"):
    r = json.loads(line)
    if r.get("sampleKind") != "event": continue
    tok[r["tokenId"]].append(r["anchorAt"])
c = Counter(); allc = Counter()
for t, ats in tok.items():
    ats.sort()
    for i, at in enumerate(ats):
        if at[:10] in FULL:
            allc[int(at[11:13])] += 1
            if i == 0: c[int(at[11:13])] += 1
prof = [c[h] / len(FULL) for h in range(24)]
json.dump({"first_per_hour": prof, "all_per_hour": [allc[h] / len(FULL) for h in range(24)]}, open("profile.json", "w"))
print("first decisions per hour:", [round(x, 1) for x in prof], "per day", round(sum(prof)))
