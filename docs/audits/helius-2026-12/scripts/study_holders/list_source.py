"""Share of rows whose linked reading was over the chain's top 25 (linkedWalletsChecked >= 21) vs RugCheck's
list (<= 20), by kind and tier proxy, 12-08..12-15. A proxy for 'the chain list was current at the row'."""
import gzip, json, collections, math
EXP = "/tmp/claude-0/s/807032852421/scratchpad/audit/exports/"
c = collections.defaultdict(collections.Counter)
for line in gzip.open(EXP + "outcomes_21d.jsonl.gz", "rt"):
    r = json.loads(line)
    if r["anchorAt"][:10] < "2026-12-08": continue
    f = r["features"]; k = r["sampleKind"]
    n = f.get("linkedWalletsChecked"); ft = f.get("freshTopHoldersChecked")
    c[k]["rows"] += 1
    if n is None: c[k]["none"] += 1
    elif n >= 21: c[k]["chain25"] += 1
    else: c[k]["rugcheck<=20"] += 1
    if ft is not None: c[k]["fresh25"] += 1
for k, x in c.items():
    n = x["rows"]
    print(k, n, {kk: f"{v/n*100:.1f}%" for kk, v in x.items() if kk != "rows"})
