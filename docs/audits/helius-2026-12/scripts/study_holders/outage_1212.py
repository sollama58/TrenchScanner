"""12-12 credits-out (04:30-15:19 UTC): match rows and Empty/linked/Block 0 known, inside vs outside the outage.
A natural 'every Helius budget at 0' (contenders included) for the user-filter lane. Aggregates only."""
import gzip, json, collections, datetime as dt
EXP = "/tmp/claude-0/s/807032852421/scratchpad/audit/exports/"
o0 = dt.datetime(2026, 12, 12, 4, 30, tzinfo=dt.timezone.utc); o1 = dt.datetime(2026, 12, 12, 15, 19, tzinfo=dt.timezone.utc)
c = collections.defaultdict(collections.Counter)
for line in gzip.open(EXP + "outcomes_21d.jsonl.gz", "rt"):
    r = json.loads(line)
    if not r["anchorAt"].startswith(("2026-12-11", "2026-12-12", "2026-12-13")): continue
    t = dt.datetime.fromisoformat(r["anchorAt"].replace("Z", "+00:00"))
    if r["anchorAt"].startswith("2026-12-12"):
        win = "12-12 outage 04:30-15:19" if o0 <= t < o1 else "12-12 outside outage"
    else:
        win = r["anchorAt"][5:10] + (" 04:30-15:19" if (t.hour, t.minute) >= (4, 30) and (t.hour, t.minute) < (15, 19) else " other hours")
    k = r["sampleKind"]; f = r["features"]
    c[(win, k)]["rows"] += 1
    for key, nm in (("emptyTop10WalletPct", "empty"), ("linkedWalletCount", "linked"), ("blockZeroHeldPct", "b0"), ("freshTop10WalletPct", "fresh")):
        if f.get(key) is not None: c[(win, k)][nm] += 1
print("| window | kind | rows | Empty known | Linked known | Block 0 known | Fresh known |\n|---|---|---:|---:|---:|---:|---:|")
for (win, k) in sorted(c):
    x = c[(win, k)]
    n = x["rows"]
    print(f"| {win} | {k} | {n} | " + " | ".join(f"{x[m]/n*100:.0f}%" for m in ("empty", "linked", "b0", "fresh")) + " |")

# Outcomes of match rows in the same clock window, outage day vs the days either side
import math
def wilson(k, n, z=1.96):
    if n == 0: return (float("nan"),) * 2
    p = k/n; d = 1+z*z/n; cc = p+z*z/(2*n); rr = z*math.sqrt(p*(1-p)/n+z*z/(4*n*n)); return ((cc-rr)/d, (cc+rr)/d)
oc = collections.defaultdict(lambda: [0, 0, 0])
for line in gzip.open(EXP + "outcomes_21d.jsonl.gz", "rt"):
    r = json.loads(line)
    if r["sampleKind"] != "match" or not r["anchorAt"].startswith(("2026-12-11", "2026-12-12", "2026-12-13")): continue
    t = dt.datetime.fromisoformat(r["anchorAt"].replace("Z", "+00:00"))
    if not ((t.hour, t.minute) >= (4, 30) and (t.hour, t.minute) < (15, 19)): continue
    if r.get("labelValue") is None: continue
    x = oc[r["anchorAt"][5:10]]
    x[0] += 1; x[1] += r["labelValue"] > 0; x[2] += (r.get("maxDrawdown1hPct") is not None and r["maxDrawdown1hPct"] <= -80)
print("\nmatch rows 04:30-15:19 by day (finalized): rows | 2x in 15 min | fell 80%+ in 1 h")
for d, (n, w, rug) in sorted(oc.items()):
    a, b = wilson(w, n); e, f = wilson(rug, n)
    print(f"{d} | {n} | {w/n*100:.1f}% [{a*100:.1f}-{b*100:.1f}] | {rug/n*100:.1f}% [{e*100:.1f}-{f*100:.1f}]")
