"""Mean fill of each family's market-learner inputs by sample kind, from the saved stats_features file."""
import json, sys, collections
import families as F
raw = sys.argv[1]
d = json.load(open(raw))
fl = json.load(open("feature_lists.json"))
mk = fl["MARKET_LEARNER_FEATURE_NAMES"]
fams = ["wallets", "linked", "snipers", "walletBook", "liveTapeFlow", "liveTapeBooks", "curveTape", "holderList", "devLaunch"]
kinds = ["event", "hourly", "entry", "match"]
print("window", d["window"], "rowsByKind", d["rowsByKind"])
print("| Family | " + " | ".join(f"{k} (n={d['kinds'][k]['rows']})" for k in kinds) + " |")
print("|---|" + "---:|" * len(kinds))
for f in fams:
    names = [n for n in mk if F.family_of(n) == f]
    cells = []
    for k in kinds:
        pp = d["kinds"][k]["presentPct"]
        vals = [pp.get(n) for n in names if pp.get(n) is not None]
        cells.append(f"{sum(vals)/len(vals):.1f}" if vals else "n/a")
    print(f"| {f} | " + " | ".join(cells) + " |")
print("dead on event rows:", d["kinds"]["event"]["dead"])
