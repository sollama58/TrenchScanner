"""Tail and recent tier match rows (not near a decision): outcome by Empty known/unknown, within coin-age buckets,
and the difference with a bootstrap 95% interval. Association, not cause. 12-07..12-14 finalized rows."""
import gzip, json, bisect, math, random, datetime as dt, collections
EXP = "/tmp/claude-0/s/807032852421/scratchpad/audit/exports/"
def ts(s): return dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
events, matches, alerts, rows = collections.defaultdict(list), collections.defaultdict(list), collections.defaultdict(list), []
for line in gzip.open(EXP + "outcomes_21d.jsonl.gz", "rt"):
    r = json.loads(line); t = ts(r["anchorAt"])
    if r["sampleKind"] == "event": events[r["tokenId"]].append(t)
    elif r["sampleKind"] == "match":
        matches[r["tokenId"]].append(t)
        if r.get("labelValue") is not None and r["anchorAt"][:10] <= "2026-12-14":
            f = r["features"]
            rows.append((r["tokenId"], t, f.get("emptyTop10WalletPct"), f.get("ageMinutes"), r["labelValue"], r.get("maxDrawdown1hPct")))
for line in gzip.open(EXP + "alerts_21d.jsonl.gz", "rt"):
    a = json.loads(line); alerts[a["tokenId"]].append(ts(a["createdAt"]))
for d in (events, matches, alerts):
    for k in d: d[k].sort()
def any_in(l, lo, hi):
    i = bisect.bisect_left(l, lo); return i < len(l) and l[i] < hi
sel = []
for tok, t, e, age, lv, dd in rows:
    if any_in(events.get(tok, []), t - 900, t + 120): continue  # near a decision: read in full, not the tail
    rec = any_in(matches.get(tok, []), t - 6*3600, t - 5) or any_in(alerts.get(tok, []), t - 6*3600, t)
    sel.append(dict(tier="recent" if rec else "tail/called", known=e is not None, age=age, win=lv > 0, rug=(dd is not None and dd <= -80)))
def rate(sub, k): return sum(r[k] for r in sub) / len(sub) if sub else float("nan")
buckets = [(0, 10), (10, 60), (60, 1e9)]
print("| tier | age (min) | Empty known: n, fell 80%+ in 1 h, 2x | Empty unknown: n, fell 80%+, 2x |\n|---|---|---|---|")
for tier in ("tail/called", "recent"):
    for lo, hi in buckets:
        k = [r for r in sel if r["tier"] == tier and r["known"] and r["age"] is not None and lo <= r["age"] < hi]
        u = [r for r in sel if r["tier"] == tier and not r["known"] and r["age"] is not None and lo <= r["age"] < hi]
        print(f"| {tier} | {lo}-{hi if hi < 1e9 else 'inf'} | {len(k)}, {rate(k,'rug')*100:.1f}%, {rate(k,'win')*100:.1f}% | {len(u)}, {rate(u,'rug')*100:.1f}%, {rate(u,'win')*100:.1f}% |")
# age-standardised difference (unknown - known) in the fell-80% rate, all non-near rows, weights = unknown rows' age mix
random.seed(3)
def std_diff(data):
    tot, num = 0, 0.0
    for lo, hi in buckets:
        k = [r for r in data if r["known"] and r["age"] is not None and lo <= r["age"] < hi]
        u = [r for r in data if not r["known"] and r["age"] is not None and lo <= r["age"] < hi]
        if k and u:
            num += len(u) * (rate(u, "rug") - rate(k, "rug")); tot += len(u)
    return num / tot
d0 = std_diff(sel)
boots = sorted(std_diff([random.choice(sel) for _ in sel]) for _ in range(1000))
print(f"\nnon-near match rows {len(sel)}: age-standardised excess fell-80% rate when Empty unknown = {d0*100:+.1f} pts [{boots[25]*100:+.1f}, {boots[974]*100:+.1f}] (1,000 bootstrap draws)")
