"""Per-day and per-hour credits for the holder-side meter labels, from the saved meter reads."""
import json, collections
RAW = "/tmp/claude-0/s/807032852421/scratchpad/audit/raw/"
day = json.load(open(RAW + "helius_20261215T172525Z.json"))
C = {c: i for i, c in enumerate(day["columns"])}
labels = ["scan/wallets", "entry-fast-path/wallets", "scan/walletBackfill", "scan/linkedWallets",
          "entry-fast-path/linkedWallets", "scan/snipers", "entry-fast-path/snipers", "scan/launchBuyers",
          "entry-fast-path/launchBuyers", "newpairs-holders", "newpairs"]
per = collections.defaultdict(lambda: collections.Counter())
calls = collections.defaultdict(lambda: collections.Counter())
for r in day["rows"]:
    f = r[C["feature"]]
    if f in labels:
        per[(r[C["t"]][:10], f)][r[C["method"]]] += r[C["credits"]]
        calls[(r[C["t"]][:10], f)][r[C["method"]]] += r[C["calls"]]
days = sorted({k[0] for k in per})
print("label | " + " | ".join(d[5:] for d in days) + " | mean 12-08..14 excl 12-12")
for f in labels:
    vals = [sum(per[(d, f)].values()) for d in days]
    mdays = [d for d in days if "2026-12-08" <= d <= "2026-12-14" and d != "2026-12-12"]
    m = sum(sum(per[(d, f)].values()) for d in mdays) / len(mdays)
    print(f, "|", " | ".join(f"{v:,.0f}" for v in vals), f"| {m:,.0f}")
print("\nby method, 12-14:")
for f in labels:
    print(f, dict(per[("2026-12-14", f)]), "calls", dict(calls[("2026-12-14", f)]))
hour = json.load(open(RAW + "helius_hour_20261215T175324Z.json"))
H = {c: i for i, c in enumerate(hour["columns"])}
ph = collections.defaultdict(lambda: collections.Counter())
for r in hour["rows"]:
    if r[H["feature"]] in labels:
        ph[r[H["t"]][5:13]][(r[H["feature"]], r[H["method"]])] += r[H["credits"]]
print("\nhour | newpairs-holders | scan/linked sigs | getTx | gPA V2 | gTFA | gMA | scan/snipers gTFA | gMA | fp/snipers gTFA")
for h in sorted(ph):
    p = ph[h]
    print(h, sum(v for (f, m), v in p.items() if f == "newpairs-holders"),
          p[("scan/linkedWallets", "getSignaturesForAddress")], p[("scan/linkedWallets", "getTransaction")],
          p[("scan/linkedWallets", "getProgramAccountsV2")], p[("scan/linkedWallets", "getTransactionsForAddress")],
          p[("scan/linkedWallets", "getMultipleAccounts")], p[("scan/snipers", "getTransactionsForAddress")],
          p[("scan/snipers", "getMultipleAccounts")], p[("entry-fast-path/snipers", "getTransactionsForAddress")])
