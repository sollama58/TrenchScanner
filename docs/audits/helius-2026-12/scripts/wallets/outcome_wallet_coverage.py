"""Per day (12-08..12-14): outcome rows by sampleKind, distinct coins, and how often the wallet
inputs were known at the row (aggregates only; rows stay in scratch)."""
import gzip, json, collections, math
P = "/tmp/claude-0/s/807032852421/scratchpad/audit/exports/outcomes_21d.jsonl.gz"
KEYS = ["emptyTop10WalletPct", "freshTop10WalletPct", "linkedWalletPct", "cexFundedPct", "sniperTop10WalletPct"]
rows = collections.Counter(); coins = collections.defaultdict(set); known = collections.Counter()
for line in gzip.open(P, "rt"):
    r = json.loads(line)
    d = (r.get("anchorAt") or "")[:10]
    if not ("2026-12-08" <= d <= "2026-12-14"):
        continue
    k = r.get("sampleKind")
    rows[(d, k)] += 1
    coins[(d, k)].add(r.get("tokenId"))
    f = r.get("features") or {}
    for key in KEYS:
        if f.get(key) is not None:
            known[(d, k, key)] += 1
def wilson(k, n, z=1.96):
    if n == 0: return (0, 0)
    p = k / n; den = 1 + z*z/n; c = p + z*z/(2*n); h = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n))
    return ((c-h)/den, (c+h)/den)
days = sorted({d for d, _ in rows})
print("| day | kind | rows | coins | " + " | ".join(KEYS) + " |")
for d in days:
    for k in ["event", "match", "emission"]:
        n = rows[(d, k)]
        if not n: continue
        cells = []
        for key in KEYS:
            kk = known[(d, k, key)]; lo, hi = wilson(kk, n)
            cells.append(f"{kk/n*100:.0f}% [{lo*100:.0f}-{hi*100:.0f}]")
        print(f"| {d} | {k} | {n} | {len(coins[(d,k)])} | " + " | ".join(cells) + " |")
