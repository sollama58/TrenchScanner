#!/usr/bin/env python3
"""The extent menu: credits (meter-anchored) and freshness anchored to today's measured values, central = C1, range
over C1-C5. Measured today (6 full days): decisions with a page <=3 min 87.2%, <=5 min 90.8%, no page <=15 min 6.2%;
hourly rows' live-tape fill 50.5% (flow, needs <=5 min) and 64.0% (books, <=15 min) in the 6 h stats window.
Anchoring: measured today + (simulated extent - simulated today) for each config. Hourly rows: measured x (sim ratio).
$ a month = credits a day x 30.4 x $5 / 1M. Usage: python3 -I menu.py"""
import json
R = json.load(open(__file__.rsplit("/", 1)[0] + "/extents.json"))
CF = ["C1", "C2", "C3", "C4", "C5"]
P_OF = lambda e: {"P8": 8, "P6": 6, "P4": 4, "P7": 7}.get(e.split("_")[0], 10)
def avg(l, f): return sum(f(x) for x in l) / len(l)
OBS = dict(le180=87.2, le300=90.8, none=6.2, h5=50.5, h15=64.0, later_none=21.6)
rows = ["P8", "P6", "P4", "idle2", "logs5", "logs0", "P8_logs5", "P7_logs0", "P6_logs0", "P4_logs0", "P10_R0"]
print("| extent | credits saved a day [range] | $ a month | decisions: page <=3 min (owner rule) [range] | <=5 min | no page <=15 min [range] | sim median / p90 age (s) | later decisions: no page | hourly rows: flow / books fill | decisions moved off the early wave |")
print("|---|---:|---:|---|---|---|---|---|---|---|")
for e in rows:
    vals = {}
    for c in CF:
        b = R[c]["base"]["summaries"]; x = R[c][e]["summaries"]
        res_b = avg(b, lambda s: s["reserve_per_min"]); res_x = avg(x, lambda s: s["reserve_per_min"])
        vals[c] = dict(
            saved=(10 - P_OF(e)) * 14400 - (res_x - res_b) * 14400,
            le180=OBS["le180"] + 100 * (avg(x, lambda s: s["all"]["le180"]) - avg(b, lambda s: s["all"]["le180"])),
            le300=OBS["le300"] + 100 * (avg(x, lambda s: s["all"]["le300"]) - avg(b, lambda s: s["all"]["le300"])),
            none=OBS["none"] + 100 * (avg(x, lambda s: s["all"]["none"]) - avg(b, lambda s: s["all"]["none"])),
            later=OBS["later_none"] + 100 * (avg(x, lambda s: s["later"]["none"]) - avg(b, lambda s: s["later"]["none"])),
            h5=OBS["h5"] * avg(x, lambda s: s["hourly"]["le300"]) / avg(b, lambda s: s["hourly"]["le300"]),
            h15=OBS["h15"] * avg(x, lambda s: s["hourly"]["le900"]) / avg(b, lambda s: s["hourly"]["le900"]),
            p50=avg(x, lambda s: s["all"]["p50"]), p90=avg(x, lambda s: min(s["all"]["p90"], 1e9)),
            moved=100 * (avg(x, lambda s: s["all"]["none"]) - avg(b, lambda s: s["all"]["none"])))
    c1 = vals["C1"]; rng = lambda k: (min(v[k] for v in vals.values()), max(v[k] for v in vals.values()))
    lo, hi = rng("saved"); l3 = rng("le180"); nn = rng("none")
    p90 = ">15 min" if c1["p90"] > 900 else f"{c1['p90']:.0f}"
    print(f"| {e} | {c1['saved']:,.0f} [{lo:,.0f}-{hi:,.0f}] | {c1['saved']*30.4*5/1e6:.2f} | {c1['le180']:.1f}% [{l3[0]:.1f}-{l3[1]:.1f}] | {c1['le300']:.1f}% | "
          f"{c1['none']:.1f}% [{nn[0]:.1f}-{nn[1]:.1f}] | {c1['p50']:.0f} / {p90} | {c1['later']:.0f}% | {c1['h5']:.0f}% / {c1['h15']:.0f}% | {max(0.0, c1['moved']):.1f} pts |")
print("\ntoday (measured) | 0 | 0 | 87.2% [86.2-88.1] | 90.8% | 6.2% [5.6-6.9] | 27 / 247 | 22% | 50.5% / 64.0% |")
