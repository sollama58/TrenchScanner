"""Sizes the graduated pools the curve tape follows for *alerted* coins (inferred: graduation taken
as peakMcapUsd >= threshold). For each alerted mint (first alert), a pool is followed from roughly
its peak time (graduation proxy) to max(first alert + 120 min, peak + 15 min): the always-follow
window (CURVE_TAPE_ALERTED_ALWAYS_MINUTES 120). Prints the mean number of such pools alive per hour
on 12-14 and 12-15 for several thresholds. Aggregates only."""
import gzip, json, collections, datetime as dt
P = "/tmp/claude-0/s/807032852421/scratchpad/audit/exports/alerts_21d.jsonl.gz"
first = {}
for line in gzip.open(P, "rt"):
    d = json.loads(line)
    m = d["mintAddress"]; t = dt.datetime.fromisoformat(d["createdAt"].replace("Z", "+00:00"))
    if m not in first or t < first[m][0]:
        first[m] = (t, d.get("peakMcapUsd") or 0, d.get("peakMcapAt"), d.get("coinAthMcapUsd") or 0)
def parse(s):
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00")) if s else None
for day in ("2026-12-13", "2026-12-14", "2026-12-15"):
    d0 = dt.datetime.fromisoformat(day + "T00:00:00+00:00")
    alerted = [v for v in first.values() if d0 <= v[0] < d0 + dt.timedelta(days=1)]
    out = [f"{day}: distinct mints first alerted {len(alerted)}"]
    for thr in (60_000, 80_000, 100_000):
        grads = [v for v in alerted if max(v[1], v[3]) >= thr]
        # pool-minutes alive: from graduation proxy (peak time, or alert) to max(alert+120, peak+15)
        mins = 0.0
        for t, pk, pkat, ath in grads:
            g = parse(pkat) or t
            g = max(g, t)
            end = max(t + dt.timedelta(minutes=120), g + dt.timedelta(minutes=15))
            mins += max(0.0, (end - g).total_seconds() / 60)
        out.append(f"thr ${thr//1000}k: {len(grads)} graduated-proxy ({len(grads)/max(1,len(alerted))*100:.1f}%), mean pools alive {mins/1440:.1f}")
    print(" | ".join(out))
