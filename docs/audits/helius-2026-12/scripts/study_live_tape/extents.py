#!/usr/bin/env python3
"""Runs every extent against today's settings on each simulator configuration (paired, 3 seeds x 8 days, the
first day discarded) and writes extents.json: summaries, credit deltas and the per-decision transition matrix
P(extent's page state | today's page state). Usage: python3 -I extents.py"""
import json, sys
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from tapesim2 import DEFAULTS, world, run, summary, transitions
here = __file__.rsplit("/", 1)[0]
cfgs = json.load(open(here + "/configs.json"))
if len(sys.argv) > 1: cfgs = {k: v for k, v in cfgs.items() if k in sys.argv[1:]}
EXT = {
    "base": {},
    "P8": {"P": 8}, "P6": {"P": 6}, "P4": {"P": 4},
    "idle2": {"idle": 2},
    "logs5": {"logs_max": 5}, "logs0": {"logs_max": 0},
    "P8_idle2": {"P": 8, "idle": 2}, "P6_idle2": {"P": 6, "idle": 2}, "P4_idle2": {"P": 4, "idle": 2},
    "P8_logs5": {"P": 8, "logs_max": 5}, "P6_logs5": {"P": 6, "logs_max": 5}, "P4_logs5": {"P": 4, "logs_max": 5},
    "P7_logs0": {"P": 7, "logs_max": 0}, "P6_logs0": {"P": 6, "logs_max": 0}, "P4_logs0": {"P": 4, "logs_max": 0},
    "P10_R0": {"R": 0}, "P6_R0": {"P": 6, "R": 0},
}
SEEDS = (1, 2, 3)
import os
res = json.load(open(here + "/extents.json")) if os.path.exists(here + "/extents.json") else {}
for cname, over in cfgs.items():
    res[cname] = {}
    worlds = {}
    base_dec = {}
    for ename, eo in EXT.items():
        sums, trans = [], []
        for seed in SEEDS:
            p = dict(DEFAULTS); p.update(over); p.update(seed=seed, days=8); p.update(eo)
            if seed not in worlds:
                worlds[seed] = world(p)
            dec, hourly, acc = run(p, worlds[seed])
            if ename == "base":
                base_dec[seed] = (dec, hourly)
            sums.append(summary(dec, hourly, acc))
            trans.append(transitions(base_dec[seed][0], dec))
            # hourly rows transitions too
            trans[-1]["_hourly"] = transitions({k: ("h", v, 0, None) for k, v in base_dec[seed][1].items()},
                                               {k: ("h", v, 0, None) for k, v in hourly.items()})
        res[cname][ename] = dict(summaries=sums, transitions=trans)
        s = sums[0]
        print(cname, ename, f"credits {sum(x['credits_per_day'] for x in sums)/3:,.0f}",
              f"<=3m {sum(x['all']['le180'] for x in sums)/3:.3f} none {sum(x['all']['none'] for x in sums)/3:.3f}", flush=True)
json.dump(res, open(here + "/extents.json", "w"), default=float)
