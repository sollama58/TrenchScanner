#!/usr/bin/env python3
"""Daily level of the wallet-book-derived model inputs on decision rows (sampleKind=event), from the
outcomes export. Shows how the inputs moved with the trade tape's inflow: busy coins lost to the dead
Pump.fun lane 11-16..11-27, called share 0.5 11-21..11-27, back to every coin 11-27.
Usage: python3 -I book_timeseries.py <outcomes_21d.jsonl.gz>
Aggregates only."""
import gzip, json, sys
from collections import defaultdict
import math

F = ["knownWinnerFirstBuyers", "knownDumperFirstBuyers", "walletRiskScoredTop10", "walletWinTop10Max",
     "walletWinFirstBuyersMean", "walletWinHighSupplyPct", "cleanWinnerRecentBuyers", "cleanWinnerRecentShare",
     "recentBuyersOwn2xMean", "recentBuyersRead", "walletScoreRecentBuyersScored", "winnerRecentBuyers",
     "kolBundledPct", "walletRiskTop10Max"]
agg = defaultdict(lambda: defaultdict(list))
kinds = defaultdict(int)
with gzip.open(sys.argv[1], "rt") as fh:
    for line in fh:
        r = json.loads(line)
        kinds[r["sampleKind"]] += 1
        if r["sampleKind"] != "event":
            continue
        d = r["anchorAt"][:10]
        f = r.get("features") or {}
        agg[d]["n"].append(1)
        for k in F:
            v = f.get(k)
            agg[d][k].append(v if isinstance(v, (int, float)) and not isinstance(v, bool) else None)
print(dict(kinds))
def mean(xs):
    xs = [x for x in xs if x is not None]
    return sum(xs) / len(xs) if xs else float("nan")
def pos(xs):
    xs = [x for x in xs if x is not None]
    return 100 * sum(1 for x in xs if x > 0) / len(xs) if xs else float("nan")
def fill(xs):
    return 100 * sum(1 for x in xs if x is not None) / len(xs) if xs else float("nan")
print("| day | rows | knownWinnerFB mean | KWFB>0 % | knownDumperFB mean | riskScoredTop10 mean | winTop10Max mean | cleanWinnerRB>0 % | cleanWinnerShare mean | own2xMean mean | WS scored/read | winnerRB>0 % | recentBuyersRead fill % |")
print("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
for d in sorted(agg):
    a = agg[d]
    n = len(a["n"])
    ws = [ (s / r) for s, r in zip(a["walletScoreRecentBuyersScored"], a["recentBuyersRead"]) if s is not None and r]
    print(f"| {d} | {n} | {mean(a['knownWinnerFirstBuyers']):.3f} | {pos(a['knownWinnerFirstBuyers']):.1f} | "
          f"{mean(a['knownDumperFirstBuyers']):.3f} | {mean(a['walletRiskScoredTop10']):.2f} | {mean(a['walletWinTop10Max']):.1f} | "
          f"{pos(a['cleanWinnerRecentBuyers']):.1f} | {mean(a['cleanWinnerRecentShare']):.4f} | {mean(a['recentBuyersOwn2xMean']):.4f} | "
          f"{(sum(ws)/len(ws) if ws else float('nan')):.3f} | {pos(a['winnerRecentBuyers']):.1f} | {fill(a['recentBuyersRead']):.1f} |")
