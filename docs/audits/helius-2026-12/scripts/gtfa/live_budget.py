#!/usr/bin/env python3
"""liveTape gTFA (scan + fast path) plus the tape-logs feed's credits, which liveTape.ts chargeLogs() takes
from the same bucket (LIVE_TAPE_PAGES_PER_CYCLE 10 pages = 100 credits a minute, + 3 first pages a minute).
Per day, credits per minute against the 100 ceiling. Usage: python3 -I live_budget.py <helius day json> [<helius hour json>]"""
import json, sys
from collections import defaultdict
def load(fn, n):
    d = json.load(open(fn)); ix = {c: i for i, c in enumerate(d["columns"])}
    agg = defaultdict(lambda: [0, 0])
    for r in d["rows"]:
        f, m, k = r[ix["feature"]], r[ix["method"]], r[ix["t"]][:n]
        if f in ("scan/liveTape", "entry-fast-path/liveTape") and m == "getTransactionsForAddress": agg[k][0] += r[ix["credits"]]
        if f.endswith("/tape-logs"): agg[k][1] += r[ix["credits"]]
    return agg
day = load(sys.argv[1], 10)
full = ["2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"]
for k in sorted(day):
    p, l = day[k]; print(k, "pages", p, "logs", l, "total", p + l, "per min", round((p + l) / 1440, 1))
m = [sum(day[k][i] for k in full) / len(full) for i in (0, 1)]
print("mean6 pages", round(m[0]), "logs", round(m[1]), "total", round(sum(m)), "per min", round(sum(m) / 1440, 1))
if len(sys.argv) > 2:
    for k, (p, l) in sorted(load(sys.argv[2], 13).items()):
        print(k, "pages", p, "logs", l, "per hour", p + l, "(ceiling 6000 + 1800 first-page reserve)")
