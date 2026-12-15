#!/usr/bin/env python3
"""Called coins a day (distinct tokens first alerted that day, with an outcome row: the trade tape's
pendingCalledCoins population) against tapes stored a day (tradetape stats, by readAt day).
Usage: python3 -I called_coins.py <alerts_21d.jsonl.gz> <tradetape.json>
Aggregates only."""
import gzip, json, sys
from collections import defaultdict
first = {}
with gzip.open(sys.argv[1], "rt") as fh:
    for line in fh:
        a = json.loads(line)
        if not a.get("candidateOutcomeId"):
            continue
        t = a["createdAt"]
        if a["tokenId"] not in first or t < first[a["tokenId"]]:
            first[a["tokenId"]] = t
per_day = defaultdict(int)
for t in first.values():
    per_day[t[:10]] += 1
tt = json.load(open(sys.argv[2]))
ix = {c: i for i, c in enumerate(tt["columns"])}
tapes = defaultdict(lambda: defaultdict(int))
for r in tt["reads"]:
    if r[ix["reason"]] != "called":
        continue
    tapes[r[ix["day"]]][f'{r[ix["source"]]}/{r[ix["status"]]}'] += r[ix["tapes"]]
print("| day | called coins (first alert) | done | partial | busy failed (last write) | helius:failed |")
print("|---|---:|---:|---:|---:|---:|")
tot = defaultdict(int)
for d in sorted(per_day):
    if d < "2026-12-01":
        continue
    T = tapes.get(d, {})
    print(f"| {d} | {per_day[d]} | {T.get('helius/done',0)} | {T.get('helius/partial',0)} | {T.get('helius:busy/failed',0)} | {T.get('helius:failed/failed',0)} |")
full = ["2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-13","2026-12-14"]
c = sum(per_day[d] for d in full) / len(full)
dn = sum(tapes[d].get('helius/done',0) for d in full) / len(full)
pt = sum(tapes[d].get('helius/partial',0) for d in full) / len(full)
print(f"mean of {full}: called {c:.1f}, done {dn:.1f}, partial {pt:.1f}, taped share {(dn+pt)/c:.3f}, busy inflow (called - done) {c-dn:.1f}")
