#!/usr/bin/env python3
"""Trade tape gTFA pages: meter calls vs pages in stored TokenTradeTape rows, per day, and the remainder
(hand-off pages of busy called coins, overwritten by later rows; plus in-flight reads; minus seed pages billed to snipers).
'called/helius:busy/failed' rows are Pump.fun-lane failures (3 calls each, no Helius pages).
Usage: python3 -I tape_pages.py <helius day json> <tradetape json>"""
import json, sys
from collections import defaultdict
h = json.load(open(sys.argv[1])); t = json.load(open(sys.argv[2]))
hc = {c: i for i, c in enumerate(h["columns"])}
meter = defaultdict(int)
for r in h["rows"]:
    if r[hc["feature"]] == "trade-tape" and r[hc["method"]] == "getTransactionsForAddress":
        meter[r[hc["t"]][:10]] += r[hc["calls"]]
tc = {c: i for i, c in enumerate(t["columns"])}
lane = defaultdict(lambda: defaultdict(lambda: [0, 0, 0]))
for r in t["reads"]:
    k = f'{r[tc["reason"]]}/{r[tc["source"]]}/{r[tc["status"]]}'
    c = lane[r[tc["day"]]][k]; c[0] += r[tc["tapes"]]; c[1] += r[tc["calls"]]; c[2] += r[tc["trades"]]
full = ["2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"]
print("day | meter calls | stored helius pages | remainder | partial tapes | done tapes | busy samples (tapes, pages) | done trades/page | partial trades/page")
acc = defaultdict(float)
for d in full:
    L = lane[d]
    helius = sum(v[1] for k, v in L.items() if "/helius/" in k or k.startswith("sample/helius:busy"))
    rem = meter[d] - helius
    part = L["called/helius/partial"]; done = L["called/helius/done"]; bs = L["sample/helius:busy/failed"]
    print(d, meter[d], helius, rem, part[0], done[0], (bs[0], bs[1]), round(done[2]/done[1],1), round(part[2]/part[1],1))
    for k, v in (("meter", meter[d]), ("helius", helius), ("rem", rem), ("part", part[0]), ("partpg", part[1]), ("done", done[0]), ("donepg", done[1]), ("bs", bs[0]), ("bspg", bs[1]), ("sdone", L["sample/helius/done"][0]), ("sdonepg", L["sample/helius/done"][1])):
        acc[k] += v / len(full)
print("mean6:", {k: round(v, 1) for k, v in acc.items()})
print("remainder per partial tape (inferred hand-off pages, upper bound on h):", round(acc["rem"] / acc["part"], 1))
print("busy sample pages each:", round(acc["bspg"] / acc["bs"], 1), " credits/day:", round(acc["bspg"] * 10))
