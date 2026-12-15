"""Budget regime and repeat-read bounds for the wallet lines, from saved reads only.
1. scan/wallets getTokenAccountsByOwnerV2 per hour against the shared balance budget
   (WALLET_BALANCE_LOOKUPS_PER_CYCLE 20 wallets x 2 calls x 60 cycles = 2,400 calls an hour).
2. scan/linkedWallets getProgramAccountsV2 per hour against LINKED_HOLDER_READS_PER_CYCLE 5 x 60.
3. Repeat full balance reads in the hour before the lookups read (17:38): full reads from the hour
   meter vs distinct wallets whose WalletHoldingsCache.checkedAt moved in that hour.
4. User-filter-matched coins per 6 h (RECENT_ALERT_MS) vs coins in band (heartbeat inBand).
"""
import json, gzip, collections, datetime as dt
RAW = "/tmp/claude-0/s/807032852421/scratchpad/audit/raw/"
EXP = "/tmp/claude-0/s/807032852421/scratchpad/audit/exports/"
hour = json.load(open(RAW + "helius_hour_20261215T175324Z.json"))
H = {c: i for i, c in enumerate(hour["columns"])}
per = collections.defaultdict(lambda: collections.Counter())
for r in hour["rows"]:
    per[r[H["t"]][11:13]][(r[H["feature"]], r[H["method"]])] += r[H["calls"]]
print("hour | scan/wallets TABO | shared cap 2400 | excess (contender, inferred) | fast TABO | backfill TABO | linked gPA V2 | cap 300")
for h in sorted(per):
    p = per[h]
    sw = p[("scan/wallets", "getTokenAccountsByOwnerV2")]
    print(h, sw, 2400, sw - 2400, p[("entry-fast-path/wallets", "getTokenAccountsByOwnerV2")],
          p[("scan/walletBackfill", "getTokenAccountsByOwnerV2")], p[("scan/linkedWallets", "getProgramAccountsV2")], 300)
# 3. repeat reads, window 16:38-17:38 (lookups read at 17:38:14)
lk = {r["table"]: r for r in json.load(open(RAW + "stats_ops_lookups_20261215T173814Z.json"))}
def tabo(h):
    p = per[h]
    return sum(p[(f, "getTokenAccountsByOwnerV2")] for f in ("scan/wallets", "entry-fast-path/wallets", "scan/walletBackfill"))
end17 = 53 + 24 / 60  # the hour file ends 17:53:24
calls = tabo("16") * 22 / 60 + tabo("17") * 38 / end17
reads = calls / 2
distinct = lk["Wallet holdings (Helius)"]["lastHour"]
print(f"\nwindow 16:38-17:38: balance calls ~{calls:,.0f} -> full wallet reads ~{reads:,.0f}; distinct wallets checked {distinct:,}")
print(f"repeat full reads in the hour >= {reads - distinct:,.0f} ({(reads - distinct) / reads * 100:.0f}% of full reads)")
print("Wallet age rows checked last 24h:", lk["Wallet age (Helius)"]["last24h"], " last hour:", lk["Wallet age (Helius)"]["lastHour"])
# 4. matched coins per 6 h window, 12-13 and 12-14
match_times = collections.defaultdict(list)
event_coins = collections.defaultdict(set)
for line in gzip.open(EXP + "outcomes_21d.jsonl.gz", "rt"):
    r = json.loads(line)
    a = r.get("anchorAt") or ""
    if not ("2026-12-13" <= a[:10] <= "2026-12-14"):
        continue
    t = dt.datetime.fromisoformat(a.replace("Z", "+00:00"))
    if r.get("sampleKind") == "match":
        match_times[r["tokenId"]].append(t)
    elif r.get("sampleKind") == "event":
        event_coins[t.strftime("%m-%d %H")].add(r["tokenId"])
start = dt.datetime(2026, 12, 13, 6, tzinfo=dt.timezone.utc)
print("\n6 h window end | distinct coins with a user-filter match row in the 6 h before")
for k in range(0, 43, 6):
    end = start + dt.timedelta(hours=k)
    n = sum(1 for ts in match_times.values() if any(end - dt.timedelta(hours=6) <= x < end for x in ts))
    print(end.strftime("%m-%d %H:%M"), n)
cur = json.load(open(RAW + "worker_20261215T172535Z.json"))
scan = [j for j in cur["jobs"] if j["job"] == "scan"][0]["lastRun"]
print("heartbeat inBand", scan["inBand"], "tracked", scan["tracked"])
