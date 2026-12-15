#!/usr/bin/env python3
"""All TokenTradeTape lanes (reason/source/status): tapes and stored calls per day, mean of 12-08..12-14 excl 12-12.
Usage: python3 -I tape_lanes.py <tradetape json>"""
import json, sys
from collections import defaultdict
t = json.load(open(sys.argv[1])); tc = {c: i for i, c in enumerate(t["columns"])}
full = ["2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"]
acc = defaultdict(lambda: [0.0, 0.0, 0.0])
for r in t["reads"]:
    if r[tc["day"]] not in full: continue
    k = f'{r[tc["reason"]]}/{r[tc["source"]]}/{r[tc["status"]]}'
    for i, c in enumerate(("tapes", "calls", "trades")): acc[k][i] += r[tc[c]] / len(full)
for k, v in sorted(acc.items(), key=lambda kv: -kv[1][1]):
    print(f"{k:40} tapes/day {v[0]:8.1f}  calls/day {v[1]:8.1f}  calls/tape {v[1]/v[0] if v[0] else 0:6.1f}")
