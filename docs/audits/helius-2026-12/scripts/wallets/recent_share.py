"""Share of decided coins (event rows, 12-08..12-14 less 12-12) that were 'recent' at the decision:
a user-filter match row on the same coin in the 6 h before (RECENT_ALERT_MS), or a model call
(alerts export) in the 6 h before. Indicative of how much of the band the recent tier covers."""
import gzip, json, collections, datetime as dt, math
EXP = "/tmp/claude-0/s/807032852421/scratchpad/audit/exports/"
def ts(s): return dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
matches = collections.defaultdict(list); events = []
for line in gzip.open(EXP + "outcomes_21d.jsonl.gz", "rt"):
    r = json.loads(line)
    a = r.get("anchorAt")
    if not a or not ("2026-12-07" <= a[:10] <= "2026-12-14"):
        continue
    if r.get("sampleKind") == "match":
        matches[r["tokenId"]].append(ts(a))
    elif r.get("sampleKind") == "event" and a[:10] >= "2026-12-08" and a[:10] != "2026-12-12":
        events.append((r["tokenId"], ts(a)))
calls = collections.defaultdict(list)
for line in gzip.open(EXP + "alerts_21d.jsonl.gz", "rt"):
    r = json.loads(line)
    c = r.get("createdAt")
    if c and "2026-12-07" <= c[:10] <= "2026-12-14":
        calls[r["tokenId"]].append(ts(c))
def wilson(k, n, z=1.96):
    p = k / n; den = 1 + z*z/n; c = p + z*z/(2*n); h = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n))
    return (c-h)/den*100, (c+h)/den*100
W = dt.timedelta(hours=6); W3 = dt.timedelta(days=3)
k_match = sum(1 for t, a in events if any(a - W <= x < a for x in matches.get(t, [])))
k_call6 = sum(1 for t, a in events if any(a - W <= x < a for x in calls.get(t, [])))
k_any = sum(1 for t, a in events if any(a - W <= x < a for x in matches.get(t, []) + calls.get(t, [])))
n = len(events)
for name, k in [("user-filter match in prior 6 h", k_match), ("model call in prior 6 h", k_call6), ("either", k_any)]:
    lo, hi = wilson(k, n)
    print(f"{name}: {k}/{n} = {k/n*100:.1f}% [{lo:.1f}-{hi:.1f}]")
print("distinct called coins per day:", {d: len({t for t, xs in calls.items() for x in xs if x.strftime('%m-%d') == d}) for d in ['12-08','12-09','12-10','12-11','12-13','12-14']})
