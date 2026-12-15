"""Band-to-decision time and wallet-check holds. Event rows' minutesSinceFirstInBand and ageMinutes (decision rows,
12-08..12-15); the scanner's boot from bootAgeSeconds on the newest rows; holds since boot from the heartbeat."""
import gzip, json, math, statistics as st, datetime as dt, collections
EXP = "/tmp/claude-0/s/807032852421/scratchpad/audit/exports/"
RAW = "/tmp/claude-0/s/807032852421/scratchpad/audit/raw/"
ev = []; newest = None
for line in gzip.open(EXP + "outcomes_21d.jsonl.gz", "rt"):
    r = json.loads(line)
    t = dt.datetime.fromisoformat(r["anchorAt"].replace("Z", "+00:00"))
    if r.get("bootAgeSeconds") is not None and (newest is None or t > newest[0]):
        newest = (t, r["bootAgeSeconds"])
    if r["sampleKind"] != "event" or r["anchorAt"][:10] < "2026-12-08": continue
    f = r["features"]
    ev.append((f.get("minutesSinceFirstInBand"), f.get("ageMinutes"), f.get("blockZeroHeldPct"), f.get("linkedWalletCount"),
               f.get("emptyTop10WalletPct"), r["anchorAt"][:10]))
def q(xs, p):
    xs = sorted(xs); return xs[min(len(xs)-1, int(p*len(xs)))]
band = [e[0] for e in ev if e[0] is not None]
age = [e[1] for e in ev if e[1] is not None]
print(f"event rows 12-08..12-15: {len(ev)}; minutesSinceFirstInBand known {len(band)}: median {q(band,.5):.1f}, p10 {q(band,.1):.1f}, p90 {q(band,.9):.1f}")
print(f"  share decided at their first in-band minute (<1 min): {sum(1 for x in band if x < 1)/len(band)*100:.1f}%; <5 min: {sum(1 for x in band if x < 5)/len(band)*100:.1f}%")
print(f"ageMinutes: median {q(age,.5):.1f}, p10 {q(age,.1):.1f}, p90 {q(age,.9):.1f}; share < 10 min (no launch-read or linked wait): {sum(1 for x in age if x < 10)/len(age)*100:.1f}%")
young = [e for e in ev if e[1] is not None and e[1] < 10]
old = [e for e in ev if e[1] is not None and e[1] >= 10]
for nm, sub in (("<10 min", young), (">=10 min", old)):
    n = len(sub)
    print(f"  {nm}: n={n}, Block 0 known {sum(1 for e in sub if e[2] is not None)/n*100:.1f}%, linked known {sum(1 for e in sub if e[3] is not None)/n*100:.1f}%")
bt = newest[0] - dt.timedelta(seconds=newest[1])
hb = json.load(open(RAW + "worker_20261215T172535Z.json"))
scan = [j for j in hb["jobs"] if j["job"] == "scan"][0]
at = dt.datetime.fromisoformat(scan["lastRunAt"].replace("Z", "+00:00"))
up_h = (at - bt).total_seconds() / 3600
holds = scan["lastRun"]["decisionHoldsSinceBoot"]
print(f"\nscanner boot ~{bt:%m-%d %H:%M} UTC (newest row {newest[0]:%m-%d %H:%M}, bootAge {newest[1]} s); heartbeat {at:%H:%M}; up {up_h:.1f} h")
print("decision holds since boot:", holds, {k: f"{v/up_h:.1f}/h" for k, v in holds.items()})
ev_up = sum(1 for e in ev if e[5] == "2026-12-15")
print("event rows on 12-15 (to 17:38 export):", ev_up)
