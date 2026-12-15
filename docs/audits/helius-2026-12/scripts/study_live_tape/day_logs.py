#!/usr/bin/env python3
"""Per full day: the logs feed's credits and the pages' (meter), against the share of decisions with a page
<=5 min and with no page (export). A day-level check of whether more logs spend means fresher or staler pages
at decisions. n = 6 days: suggestive only. Usage: python3 -I day_logs.py <helius day json> <outcomes.jsonl.gz>"""
import gzip, json, sys
from collections import defaultdict, Counter
d = json.load(open(sys.argv[1])); ix = {c: i for i, c in enumerate(d["columns"])}
pages = Counter(); logs = Counter()
for r in d["rows"]:
    f, m, k = r[ix["feature"]], r[ix["method"]], r[ix["t"]][:10]
    if f in ("scan/liveTape", "entry-fast-path/liveTape") and m == "getTransactionsForAddress": pages[k] += r[ix["credits"]]
    if f.endswith("/tape-logs"): logs[k] += r[ix["credits"]]
c = defaultdict(Counter)
for line in gzip.open(sys.argv[2], "rt"):
    r = json.loads(line)
    if r.get("sampleKind") != "event": continue
    f = r.get("features") or {}; k = r["anchorAt"][:10]
    c[k]["n"] += 1
    if f.get("shapeAgeSec") is not None: c[k]["le5"] += 1
    elif f.get("recentBuyersRead") is None: c[k]["none"] += 1
FULL = ["2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"]
xs, ys, zs = [], [], []
print("day | logs credits | page credits | logs share of the live tape | decisions | page <=5m | no page")
for k in FULL:
    n = c[k]["n"]; share = logs[k] / (logs[k] + pages[k])
    print(f"{k} | {logs[k]:,.0f} | {pages[k]:,.0f} | {share:.2f} | {n} | {c[k]['le5']/n:.3f} | {c[k]['none']/n:.3f}")
    xs.append(share); ys.append(c[k]["le5"] / n); zs.append(n)
import statistics as st
def corr(a, b):
    ma, mb = st.mean(a), st.mean(b)
    return sum((x-ma)*(y-mb) for x, y in zip(a, b)) / (sum((x-ma)**2 for x in a) * sum((y-mb)**2 for y in b)) ** 0.5
print(f"correlation(logs share, page<=5m) = {corr(xs, ys):+.2f}; correlation(decisions, page<=5m) = {corr(zs, ys):+.2f}; correlation(logs share, decisions) = {corr(xs, zs):+.2f}")
