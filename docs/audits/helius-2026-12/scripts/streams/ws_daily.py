"""Per-day websocket messages, credits and bytes per message, per stream label (saved meter, day grain)."""
import json, collections
RAW = "/tmp/claude-0/s/807032852421/scratchpad/audit/raw/"
d = json.load(open(RAW + "helius_20261215T172525Z.json"))
cols = d["columns"]
agg = collections.defaultdict(lambda: [0, 0])
for r in d["rows"]:
    x = dict(zip(cols, r))
    if x["method"] != "websocket":
        continue
    a = agg[(x["feature"], x["t"][:10])]
    a[0] += x["calls"]; a[1] += x["credits"]
feats = sorted({f for f, _ in agg})
days = sorted({t for _, t in agg})
for f in feats:
    print(f"\n{f}")
    print("| day | messages | credits | bytes/msg | MB |")
    print("|---|---:|---:|---:|---:|")
    for t in days:
        m, c = agg.get((f, t), [0, 0])
        if m == 0 and c == 0:
            continue
        print(f"| {t} | {m:,} | {c:,} | {c/2*100000/m if m else 0:,.0f} | {c/2*0.1:,.1f} |")
