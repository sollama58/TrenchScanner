"""Hour-grain view (12-15 03:00-17:53 UTC) of selected features, credits and calls."""
import json, collections, sys
RAW = "/tmp/claude-0/s/807032852421/scratchpad/audit/raw/"
h = json.load(open(RAW + "helius_hour_20261215T175324Z.json"))
cols = h["columns"]
want = sys.argv[1:] or ["stream/live-trades", "live-trades", "stream/live-curve", "live-curves", "worker-scanner", "stream/holders-curves-burns/tape-logs", "stream/holders-curves-burns/curves"]
tab = collections.defaultdict(dict)
for r in h["rows"]:
    d = dict(zip(cols, r))
    key = (d["feature"], d["method"])
    if d["feature"] in want:
        c = tab[d["t"][11:13]].get(key, [0, 0])
        tab[d["t"][11:13]][key] = [c[0] + d["calls"], c[1] + d["credits"]]
keys = sorted({k for v in tab.values() for k in v})
print("| hour | " + " | ".join(f"{k[0]} {k[1]} (credits/calls)" for k in keys) + " |")
print("|" + "---|" * (len(keys) + 1))
for hr in sorted(tab):
    print(f"| {hr} | " + " | ".join(f"{tab[hr].get(k, [0,0])[1]:,}/{tab[hr].get(k, [0,0])[0]:,}" for k in keys) + " |")
