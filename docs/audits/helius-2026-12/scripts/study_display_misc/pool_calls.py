"""How many calls lean on graduated pools (curve tape "pool" path segments in the exit lab), and
the asked-pool population from calls and matches. Aggregates only.
graduated at the decision: the outcome row's `graduated` input. Graduation after the call: proxy,
peak 1h market cap >= $65k on a coin not graduated at the call (Pump.fun graduates near $60-90k)."""
import json, gzip, collections, datetime as dt, math
E = "/tmp/claude-0/s/807032852421/scratchpad/audit/exports/"
grad = {}; kind = {}; anchor = {}; mint_of = {}
for line in gzip.open(E + "outcomes_21d.jsonl.gz", "rt"):
    r = json.loads(line)
    f = r.get("features") or {}
    grad[r["id"]] = f.get("graduated"); kind[r["id"]] = r["sampleKind"]; anchor[r["id"]] = r["anchorAt"]; mint_of[r["id"]] = r["mintAddress"]
def wilson(k, n, z=1.96):
    if n == 0: return (0, 0)
    p = k/n; d = 1 + z*z/n; c = p + z*z/(2*n); h = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n)); return ((c-h)/d, (c+h)/d)
calls = collections.Counter(); seen = set()
days = collections.defaultdict(lambda: collections.Counter())
for line in gzip.open(E + "alerts_21d.jsonl.gz", "rt"):
    a = json.loads(line)
    oid = a.get("candidateOutcomeId")
    key = (a["mintAddress"], oid)
    if key in seen: continue
    seen.add(key)
    g = grad.get(oid)
    pk = a.get("peakMcapUsd") or 0
    d = a["createdAt"][:10]
    days[d]["calls"] += 1
    if g == 1: days[d]["grad_at_call"] += 1
    elif (a.get("peak1hReturnPct") is not None and a.get("anchorMcapUsd")):
        peak1h = a["anchorMcapUsd"] * (1 + a["peak1hReturnPct"] / 100)
        if peak1h >= 65_000: days[d]["grad_within_1h_proxy"] += 1
tot = collections.Counter()
for d in sorted(days):
    if d >= "2026-12-08": tot.update(days[d])
n = tot["calls"]
for k in ("grad_at_call", "grad_within_1h_proxy"):
    lo, hi = wilson(tot[k], n)
    print(f"calls 12-08..12-15 (distinct coin x decision): {n}; {k}: {tot[k]} ({100*tot[k]/n:.1f}%, 95% {100*lo:.1f}-{100*hi:.1f})")
# Matches graduated at the match (asked pools from Live Feed filter matches), per day.
m = collections.Counter(); mg = collections.Counter()
for oid, k in kind.items():
    if k != "match": continue
    d = anchor[oid][:10]
    m[d] += 1
    if grad.get(oid) == 1: mg[d] += 1
for d in ("2026-12-12", "2026-12-13", "2026-12-14"):
    c = days[d]
    print(f"{d}: calls {c['calls']}, graduated at call {c['grad_at_call']}; match rows {m[d]}, graduated at match {mg[d]}")
    # Lower bound of asked graduated pools alive (always window 120 min each, no trading extension).
    print(f"   asked graduated pools alive on average, always-window only (120 min): {(c['grad_at_call'] + mg[d]) * 120 / 1440:.1f}; at 60 min: {(c['grad_at_call'] + mg[d]) * 60 / 1440:.1f}; at 30 min: {(c['grad_at_call'] + mg[d]) * 30 / 1440:.1f}")
# Distinct mints (the asked set is per mint: CandleBackfill keeps one row a mint, its newest ask).
print("distinct graduated mints asked by a match, per day (first match that day):")
for d in ("2026-12-12", "2026-12-13", "2026-12-14"):
    ms = {mint_of[o] for o, k in kind.items() if k == "match" and anchor[o][:10] == d and grad.get(o) == 1}
    allm = {mint_of[o] for o, k in kind.items() if k == "match" and anchor[o][:10] == d}
    print(f"  {d}: graduated {len(ms)} of {len(allm)} matched mints; pools alive from the 120-min window ~{len(ms)*120/1440:.1f} (60: {len(ms)*60/1440:.1f}, 30: {len(ms)*30/1440:.1f}) if each mint is asked once")
