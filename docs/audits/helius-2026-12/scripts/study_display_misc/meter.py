"""Per-feature / per-method credits for the display/misc study. Aggregates only.
Usage: python3 meter.py [regex on feature]  -> prints 12-08..12-15 credits, mean6 (excl 12-12)."""
import json, sys, re, collections
RAW = "/tmp/claude-0/s/807032852421/scratchpad/audit/raw/"
day = json.load(open(RAW + "helius_20261215T172525Z.json"))
COLS = ["t","process","feature","method","calls","requests","errors","rateLimited","credits"]
ALLD = ["2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-12","2026-12-13","2026-12-14"]
MEAN6 = [d for d in ALLD if d != "2026-12-12"]
pat = re.compile(sys.argv[1] if len(sys.argv) > 1 else ".")
by_method = len(sys.argv) > 2 and sys.argv[2] == "m"
agg = collections.defaultdict(lambda: collections.defaultdict(lambda: [0,0,0]))
for r in day["rows"]:
    r = dict(zip(day["columns"], r)) if len(day["columns"]) == len(r) else dict(zip(COLS, r))
    if not pat.search(r["feature"]): continue
    k = (r["process"], r["feature"], r["method"] if by_method else "*")
    a = agg[k][r["t"][:10]]
    a[0] += r["calls"]; a[1] += r["requests"]; a[2] += r["credits"]
print("| process | feature | method | " + " | ".join(d[5:] for d in ALLD) + " | mean6 | calls 12-14 |")
print("|---|---|---|" + "---:|" * (len(ALLD) + 2))
tot = collections.Counter(); totm = 0
for k, v in sorted(agg.items(), key=lambda kv: -kv[1].get("2026-12-14",[0,0,0])[2]):
    vals = [v.get(d,[0,0,0])[2] for d in ALLD]
    m6 = sum(v.get(d,[0,0,0])[2] for d in MEAN6) / 6
    for d in ALLD: tot[d] += v.get(d,[0,0,0])[2]
    totm += m6
    print(f"| {k[0]} | {k[1]} | {k[2]} | " + " | ".join(f"{x:,}" for x in vals) + f" | {m6:,.0f} | {v.get('2026-12-14',[0,0,0])[0]:,} |")
print("| total | | | " + " | ".join(f"{tot[d]:,}" for d in ALLD) + f" | {totm:,.0f} | |")
