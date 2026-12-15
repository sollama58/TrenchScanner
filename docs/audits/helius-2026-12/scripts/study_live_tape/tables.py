#!/usr/bin/env python3
"""Tables from extents.json: freshness at decision, hourly rows and credits per extent and configuration.
Credits are anchored to the meter: today's ceiling P*14,400 (binding: hours at 5,215-6,610 against 6,000 on
12-15), so an extent's spend = P'*14,400 + its reserve pages + the same overshoot as today; the reserve change
comes from the simulator. The simulator's own total change is shown too (a lower bound: it under-fills quiet hours).
Usage: python3 -I tables.py [config ...]"""
import json, sys
here = __file__.rsplit("/", 1)[0]
R = json.load(open(here + "/extents.json"))
cfgs = sys.argv[1:] or list(R)
def avg(lst, f): return sum(f(x) for x in lst) / len(lst)
P_OF = lambda e: {"P8": 8, "P6": 6, "P4": 4, "P7": 7}.get(e.split("_")[0], 10)
for c in cfgs:
    base = R[c]["base"]["summaries"]
    b_res = avg(base, lambda s: s["reserve_per_min"])
    b_tot = avg(base, lambda s: s["credits_per_day"])
    print(f"\n### {c}\n")
    print("| extent | saved a day (meter-anchored) | sim's own change | reserve pages/min | decisions: page <=1 min | <=3 min | <=5 min | <=15 min | none | median age (s) | p90 age | later decisions <=3m / none | hourly rows of queued coins <=5m / <=15m | decisions on a logs-kept page |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---:|")
    for e, v in R[c].items():
        S = v["summaries"]
        res = avg(S, lambda s: s["reserve_per_min"])
        saved = (10 - P_OF(e)) * 14400 - (res - b_res) * 14400
        simd = b_tot - avg(S, lambda s: s["credits_per_day"])
        a = lambda k: avg(S, lambda s: s["all"][k])
        p90 = avg(S, lambda s: min(s["all"]["p90"], 1e9))
        p90s = ">900 (none)" if p90 > 900 else f"{p90:.0f}"
        print(f"| {e} | {saved:,.0f} | {simd:,.0f} | {res:.2f} | {a('le60'):.3f} | {a('le180'):.3f} | {a('le300'):.3f} | {a('le900'):.3f} | {a('none'):.3f} | {a('p50'):.0f} | {p90s} | "
              f"{avg(S, lambda s: s['later']['le180']):.2f} / {avg(S, lambda s: s['later']['none']):.2f} | "
              f"{avg(S, lambda s: s['hourly']['le300']):.2f} / {avg(S, lambda s: s['hourly']['le900']):.2f} | {avg(S, lambda s: s['logs_share']):.3f} |")
