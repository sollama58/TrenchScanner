#!/usr/bin/env python3
"""Scanner process boots per day, from outcome rows' bootAgeSeconds (boot = anchorAt - bootAgeSeconds, rounded to 60 s).
Usage: python3 -I boots.py <outcomes_21d.jsonl.gz>"""
import gzip, json, sys
from collections import defaultdict
from datetime import datetime, timezone
boots = set()
for line in gzip.open(sys.argv[1], "rt"):
    r = json.loads(line)
    b = r.get("bootAgeSeconds")
    if b is None: continue
    a = datetime.fromisoformat(r["anchorAt"].replace("Z", "+00:00")).timestamp()
    boots.add(int((a - b) // 60))
# merge boots within 3 minutes of each other (clock rounding)
s = sorted(boots); merged = []
for m in s:
    if merged and m - merged[-1] <= 3: continue
    merged.append(m)
per = defaultdict(int)
for m in merged:
    per[datetime.fromtimestamp(m * 60, timezone.utc).strftime("%Y-%m-%d")] += 1
for d in sorted(per): print(d, per[d])
