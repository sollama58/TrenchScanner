#!/usr/bin/env python3
"""Baseline (today's settings) of each simulator configuration against the measured targets, 3 seeds x 8 days."""
import json, sys
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from tapesim2 import DEFAULTS, world, run, summary
cfgs = json.load(open(__file__.rsplit("/", 1)[0] + "/configs.json"))
print("config | <=1m | <=3m | <=5m | none | later none | pages/min | reserve/min | logs cr/min | credits/day")
print("observed (6 full days) | .672 | .872 | .908 | .062 | .216 | 6.72 (12-14) / 6.08 | ~0-0.9 (overshoot) | 33.1 / 43.2 | 144,404 / 149,845")
for name, over in cfgs.items():
    acc = []
    for seed in (1, 2, 3):
        p = dict(DEFAULTS); p.update(over); p.update(seed=seed, days=8)
        acc.append(summary(*run(p, world(p))))
    m = lambda f: sum(f(s) for s in acc) / len(acc)
    print(f"{name} | {m(lambda s: s['all']['le60']):.3f} | {m(lambda s: s['all']['le180']):.3f} | {m(lambda s: s['all']['le300']):.3f} | "
          f"{m(lambda s: s['all']['none']):.3f} | {m(lambda s: s['later']['none']):.3f} | {m(lambda s: s['pages_per_min']):.2f} | "
          f"{m(lambda s: s['reserve_per_min']):.2f} | {m(lambda s: s['logs_per_min']):.1f} | {m(lambda s: s['credits_per_day']):,.0f}")
