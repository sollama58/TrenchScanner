"""Hour-grain curve-tape / worker-scanner lines from a saved hour read (argv[1]); prints calls,
requests, credits per hour for worker-scanner process features matching curve-tape or unlabelled."""
import json, sys, collections
h = json.load(open(sys.argv[1]))
cols = h["columns"]
print("from", h["from"], "to", h["to"])
tab = collections.defaultdict(lambda: [0, 0, 0])
for r in h["rows"]:
    d = dict(zip(cols, r))
    if d["process"] != "worker-scanner":
        continue
    f = d["feature"]
    if not (f.startswith("curve-tape") or f in ("worker-scanner", "launch-screen", "stream/holders-curves-burns/curves", "stream/holders-curves-burns/pools")):
        continue
    k = (d["t"][11:16], f, d["method"])
    t = tab[k]
    t[0] += d["calls"]; t[1] += d.get("requests", 0) or 0; t[2] += d["credits"]
for k in sorted(tab):
    print(k, "calls=%d requests=%d credits=%d" % tuple(tab[k]))
