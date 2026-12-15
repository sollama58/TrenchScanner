#!/usr/bin/env python3
"""Live tape meter lines per day (credits, calls): scan/liveTape and entry-fast-path/liveTape gTFA, the tape-logs
socket. 12-14 and the mean of 12-08..12-14 excluding 12-12. Usage: python3 -I meter_lines.py <helius day json>"""
import json, sys
from collections import defaultdict
d = json.load(open(sys.argv[1])); ix = {c: i for i, c in enumerate(d["columns"])}
agg = defaultdict(lambda: defaultdict(lambda: [0, 0]))
for r in d["rows"]:
    f, m, k = r[ix["feature"]], r[ix["method"]], r[ix["t"]][:10]
    if f in ("scan/liveTape", "entry-fast-path/liveTape") or f.endswith("/tape-logs"):
        agg[(f, m)][k][0] += r[ix["credits"]]; agg[(f, m)][k][1] += r[ix["calls"]]
FULL = ["2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"]
for (f, m), byday in sorted(agg.items()):
    mean = sum(byday[k][0] for k in FULL) / len(FULL)
    print(f"{f} | {m} | 12-14 credits {byday['2026-12-14'][0]:,.0f} (calls {byday['2026-12-14'][1]:,}) | mean6 {mean:,.0f} | per day: " +
          ", ".join(f"{k[5:]} {byday[k][0]:,.0f}" for k in sorted(byday)))
