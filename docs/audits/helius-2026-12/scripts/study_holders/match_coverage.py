"""Holder-side readings on user-filter match rows (sampleKind=match) by the wallet stage's tier the coin was in,
and the outcomes of matches that went out with a reading unknown. Export rows 2026-12-01..12-15.

Tier proxies at the match moment t (scanJob.ts:2505-2514 order; contender has its own lane):
  near    - an event (decision) row of the same coin in [t-15 min, t+2 min] (noteNearDecision window, walletPriority.ts:154)
  recent  - otherwise, a match row or a model alert of the coin in (t-6 h, t-5 s) (RECENT_ALERT_MS, walletPriority.ts:98)
  called  - otherwise, a model alert in (t-3 d, t) (wideMapMints, linkedWallets.ts:954): not quiet, ranked by churn
  tail    - none of these: first match, ranked by churn with the quiet coins
Aggregates only.
"""
import gzip, json, math, bisect, collections, datetime as dt
import sys
START = sys.argv[1] if len(sys.argv) > 1 else "2026-12-01"
EXP = "/tmp/claude-0/s/807032852421/scratchpad/audit/exports/"
def ts(s): return dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
def wilson(k, n, z=1.96):
    if n == 0: return (float("nan"), float("nan"))
    p = k / n; d = 1 + z*z/n; c = p + z*z/(2*n); r = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n))
    return ((c-r)/d, (c+r)/d)
def fmt(k, n):
    lo, hi = wilson(k, n)
    return f"{k/n*100:.1f}% [{lo*100:.1f}-{hi*100:.1f}] (n={n})" if n else "n/a"

events = collections.defaultdict(list); matches = collections.defaultdict(list); rows = []
for line in gzip.open(EXP + "outcomes_21d.jsonl.gz", "rt"):
    r = json.loads(line)
    t = ts(r["anchorAt"])
    if r["sampleKind"] == "event": events[r["tokenId"]].append(t)
    elif r["sampleKind"] == "match":
        matches[r["tokenId"]].append(t)
        if r["anchorAt"][:10] >= START:
            f = r["features"]
            rows.append(dict(tok=r["tokenId"], t=t, day=r["anchorAt"][:10],
                             empty=f.get("emptyTop10WalletPct"), fresh=f.get("freshTop10WalletPct"),
                             linked=f.get("linkedWalletCount"), cex=f.get("cexFundedCount"),
                             b0=f.get("blockZeroHeldPct"), sniper=f.get("sniperTop10WalletPct"),
                             age=f.get("ageMinutes"), lv=r.get("labelValue"), final=r.get("finalizedAt"),
                             dd=r.get("maxDrawdown1hPct"), h2=r.get("hit2xIn15m")))
alerts = collections.defaultdict(list)
for line in gzip.open(EXP + "alerts_21d.jsonl.gz", "rt"):
    a = json.loads(line)
    alerts[a["tokenId"]].append(ts(a["createdAt"]))
for d in (events, matches, alerts):
    for k in d: d[k].sort()
def any_in(lst, lo, hi):
    i = bisect.bisect_left(lst, lo)
    return i < len(lst) and lst[i] < hi
def tier(r):
    t, k = r["t"], r["tok"]
    if any_in(events.get(k, []), t - 900, t + 120): return "near"
    if any_in(matches.get(k, []), t - 6*3600, t - 5) or any_in(alerts.get(k, []), t - 6*3600, t): return "recent"
    if any_in(alerts.get(k, []), t - 3*86400, t): return "called"
    return "tail"
for r in rows: r["tier"] = tier(r)
known = lambda v: v is not None
print("## Match rows 12-01..12-15 by tier proxy:", collections.Counter(r["tier"] for r in rows))
print("\n| tier | rows | share | Empty known | Linked known | CEX known | Block 0 known | Fresh known |\n|---|---:|---:|---|---|---|---|---|")
for tr in ["near", "recent", "called", "tail", "all"]:
    sub = [r for r in rows if tr == "all" or r["tier"] == tr]
    n = len(sub)
    print(f"| {tr} | {n} | {n/len(rows)*100:.1f}% | " + " | ".join(fmt(sum(known(r[k]) for r in sub), n) for k in ("empty", "linked", "cex", "b0", "fresh")) + " |")
print("\n## Empty known on match rows by day and tier")
days = sorted({r["day"] for r in rows})
print("| day | " + " | ".join(["all", "near", "recent", "called", "tail"]) + " |\n|---|" + "---|" * 5)
for d in days:
    cells = []
    for tr in ["all", "near", "recent", "called", "tail"]:
        sub = [r for r in rows if r["day"] == d and (tr == "all" or r["tier"] == tr)]
        cells.append(f"{sum(known(r['empty']) for r in sub)/len(sub)*100:.0f}% ({len(sub)})" if sub else "-")
    print(f"| {d[5:]} | " + " | ".join(cells) + " |")
# Outcomes of match rows by whether Empty / linked / Block 0 was known (finalized rows only)
print("\n## Outcomes of match rows (finalized, 12-01..12-14) by reading known/unknown")
fin = [r for r in rows if r["final"] and r["lv"] is not None and r["day"] <= "2026-12-14"]
print("| reading | state | rows | 2x in 15 min (labelValue>0) | fell 80%+ within 1 h (maxDrawdown1hPct <= -80) |\n|---|---|---:|---|---|")
for key, name in (("empty", "Empty"), ("linked", "Linked"), ("b0", "Block 0")):
    for state in (True, False):
        sub = [r for r in fin if known(r[key]) is state]
        n = len(sub)
        w = sum(1 for r in sub if r["lv"] > 0)
        rug = sum(1 for r in sub if r["dd"] is not None and r["dd"] <= -80)
        print(f"| {name} | {'known' if state else 'unknown'} | {n} | {fmt(w, n)} | {fmt(rug, n)} |")
# Same within the tail tier only (the coins a balance cut reaches first)
print("\n## Tail-tier match rows only (finalized)")
for key, name in (("empty", "Empty"),):
    for state in (True, False):
        sub = [r for r in fin if r["tier"] == "tail" and known(r[key]) is state]
        n = len(sub); w = sum(1 for r in sub if r["lv"] > 0); rug = sum(1 for r in sub if r["dd"] is not None and r["dd"] <= -80)
        print(f"| {name} | {'known' if state else 'unknown'} | {n} | {fmt(w, n)} | {fmt(rug, n)} |")
# Empty distribution where known: share at or above 60% (near the 80% cut)
ek = [r["empty"] for r in rows if known(r["empty"])]
print("\nEmpty known values: n", len(ek), "share >=60%:", f"{sum(1 for v in ek if v >= 60)/len(ek)*100:.1f}%",
      "share >=80% (should be ~0: the screen cuts there):", f"{sum(1 for v in ek if v >= 80)/len(ek)*100:.2f}%")
# Match rows per day and age
per_day = collections.Counter(r["day"] for r in rows)
print("match rows per day:", dict(sorted(per_day.items())))
young = [r for r in rows if r["age"] is not None and r["age"] < 10]
print("match rows with coin age < 10 min:", fmt(len(young), len(rows)))
