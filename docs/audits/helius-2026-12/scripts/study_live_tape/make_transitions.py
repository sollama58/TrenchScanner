#!/usr/bin/env python3
"""Per-decision transitions for the model test: for each simulator config and extent, P(extent's page state |
today's page state) over decisions (paired runs, 3 seeds x 8 days), and for decisions whose page stays <= 5 min
old a sample of the extra age (s), to shift shapeAgeSec. States: le3 (<=180 s), 3to5, 5to15, none.
Writes transitions.json. Usage: python3 -I make_transitions.py"""
import json, sys
import numpy as np
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from tapesim2 import DEFAULTS, world, run, cat
here = __file__.rsplit("/", 1)[0]
cfgs = json.load(open(here + "/configs.json"))
EXT = {"P8": {"P": 8}, "P6": {"P": 6}, "P4": {"P": 4}, "P8_logs5": {"P": 8, "logs_max": 5},
       "P7_logs0": {"P": 7, "logs_max": 0}, "P6_logs0": {"P": 6, "logs_max": 0}, "P4_logs0": {"P": 4, "logs_max": 0}}
CATS = ["le3", "3to5", "5to15", "none"]
out = {}
for c in ("C1", "C2", "C4"):
    out[c] = {}
    for e, eo in EXT.items():
        M = {a: {b: 0 for b in CATS} for a in CATS}; extra = {a: [] for a in CATS}
        for seed in (1, 2, 3):
            p = dict(DEFAULTS); p.update(cfgs[c]); p.update(seed=seed, days=8)
            w = world(p)
            base, _, _ = run(p, w)
            q = dict(p); q.update(eo)
            ext, _, _ = run(q, w)
            for k, v in base.items():
                if k not in ext: continue
                a0, a1 = v[1], ext[k][1]
                M[cat(a0)][cat(a1)] += 1
                if a0 is not None and a1 is not None and a0 <= 300 and a1 <= 300:
                    extra[cat(a0)].append(a1 - a0)
        out[c][e] = {a: dict(n=sum(M[a].values()), p={b: M[a][b] / max(1, sum(M[a].values())) for b in CATS},
                             extra=[float(x) for x in np.random.default_rng(0).choice(extra[a], size=min(2000, len(extra[a])), replace=False)] if extra[a] else [0.0])
                     for a in CATS}
        print(c, e, {a: {b: round(out[c][e][a]["p"][b], 3) for b in CATS} for a in CATS}, flush=True)
json.dump(out, open(here + "/transitions.json", "w"))
