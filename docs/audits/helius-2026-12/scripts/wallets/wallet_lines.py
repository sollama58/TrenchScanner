"""Wallet-read lines from the day- and hour-grain Helius meter (saved reads, aggregates only)."""
import json, sys, collections
RAW = "/tmp/claude-0/s/807032852421/scratchpad/audit/raw/"
day = json.load(open(RAW + "helius_20261215T172525Z.json"))
hour = json.load(open(RAW + "helius_hour_20261215T175324Z.json"))
print("day columns", day["columns"])
COLS = day["columns"]
FEATS = ["scan/wallets", "entry-fast-path/wallets", "scan/linkedWallets", "entry-fast-path/linkedWallets",
         "newpairs-holders", "scan/snipers", "entry-fast-path/snipers", "wallet-names", "scan/walletBackfill",
         "api /wallets/names/wallet-names", "api /wallets/:wallet/wallet-modal", "entry-fast-path/launchBuyers",
         "scan/launchBuyers", "pro-holders", "scan/onChainHolders", "entry-fast-path/onChainHolders"]
DAYS = ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-13", "2026-12-14"]
idx = {c: i for i, c in enumerate(COLS)}
agg = collections.defaultdict(lambda: collections.defaultdict(lambda: [0, 0, 0, 0, 0]))
for r in day["rows"]:
    d = r[idx["t"]][:10]
    f = r[idx["feature"]]
    m = r[idx["method"]]
    if f not in FEATS:
        continue
    a = agg[(f, m)][d]
    for j, c in enumerate(["calls", "requests", "errors", "rateLimited", "credits"]):
        a[j] += r[idx[c]] or 0
print("\n| feature | method | 12-14 calls | 12-14 requests | 12-14 errors | 12-14 credits | mean 6d credits | calls/request |")
print("|---|---|---:|---:|---:|---:|---:|---:|")
tot14 = collections.Counter(); totmean = collections.Counter()
for (f, m), byd in sorted(agg.items(), key=lambda kv: -kv[1]["2026-12-14"][4]):
    c14 = byd["2026-12-14"]
    mean = sum(byd[d][4] for d in DAYS) / len(DAYS)
    tot14[f] += c14[4]; totmean[f] += mean
    cpr = c14[0] / c14[1] if c14[1] else 0
    print(f"| {f} | {m} | {c14[0]:,} | {c14[1]:,} | {c14[2]:,} | {c14[4]:,} | {mean:,.0f} | {cpr:.2f} |")
print("\n| feature | 12-14 credits | mean 6d |")
for f in FEATS:
    if tot14[f] or totmean[f]:
        print(f"| {f} | {tot14[f]:,} | {totmean[f]:,.0f} |")
# errors and 429s over all days for these features
print("\nerrors/429 by feature, all days in file:")
e = collections.Counter(); rl = collections.Counter()
for r in day["rows"]:
    f = r[idx["feature"]]
    if f in FEATS:
        e[f] += r[idx["errors"]] or 0; rl[f] += r[idx["rateLimited"]] or 0
print(dict(e), dict(rl))
# hour grain profile for scan/wallets getTokenAccountsByOwnerV2 and linked sigs
print("\nhour grain (12-15) calls per hour:")
hidx = {c: i for i, c in enumerate(hour["columns"])}
hh = collections.defaultdict(dict)
for r in hour["rows"]:
    f = r[hidx["feature"]]; m = r[hidx["method"]]
    if (f, m) in [("scan/wallets", "getTokenAccountsByOwnerV2"), ("scan/linkedWallets", "getSignaturesForAddress"),
                  ("entry-fast-path/wallets", "getTokenAccountsByOwnerV2"), ("scan/wallets", "getMultipleAccounts"),
                  ("scan/wallets", "getSignaturesForAddress"), ("scan/linkedWallets", "getTransaction"),
                  ("scan/linkedWallets", "getProgramAccountsV2")]:
        hh[r[hidx["t"]][11:13]][f + ":" + m] = r[hidx["calls"]]
keys = sorted({k for v in hh.values() for k in v})
print("hour | " + " | ".join(keys))
for h in sorted(hh):
    print(h, "|", " | ".join(str(hh[h].get(k, 0)) for k in keys))
