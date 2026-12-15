#!/usr/bin/env python3
"""Simulator validation: today's settings, each config, 3 seeds x 8 days, against the measured targets
(outcomes export 12-08..12-14 excl 12-12; meter 12-14 / mean6; heartbeat 2026-12-15 17:24). Usage: python3 -I validate.py"""
import json, sys
from collections import defaultdict
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from tapesim2 import DEFAULTS, world, run, summary
cfgs = json.load(open(__file__.rsplit("/", 1)[0] + "/configs.json"))
print("| measure | observed | " + " | ".join(cfgs) + " |")
print("|---|---|" + "---|" * len(cfgs))
rows = defaultdict(dict)
for c, over in cfgs.items():
    S = []; L = defaultdict(list)
    for seed in (1, 2, 3):
        p = dict(DEFAULTS); p.update(over); p.update(seed=seed, days=8)
        dec, hourly, acc = run(p, world(p))
        S.append(summary(dec, hourly, acc))
        byh = defaultdict(list)
        for k, v in dec.items(): byh[v[2] // 60].append(v[1])
        for hh, vals in byh.items():
            n = len(vals); b = 0 if n < 20 else 20 if n < 30 else 30 if n < 40 else 40 if n < 50 else 50
            L[b].extend(vals)
    a = lambda f: sum(f(s) for s in S) / len(S)
    rows["decisions: page <=1 min"][c] = f"{a(lambda s: s['all']['le60']):.3f}"
    rows["decisions: page <=3 min"][c] = f"{a(lambda s: s['all']['le180']):.3f}"
    rows["decisions: page <=5 min"][c] = f"{a(lambda s: s['all']['le300']):.3f}"
    rows["decisions: no page <=15 min"][c] = f"{a(lambda s: s['all']['none']):.3f}"
    rows["later decisions: no page"][c] = f"{a(lambda s: s['later']['none']):.3f}"
    rows["<=3 min by decisions an hour (<20/20s/30s/40s/50+)"][c] = "/".join(f"{sum(1 for x in L[b] if x is not None and x <= 180)/len(L[b]):.2f}" for b in sorted(L))
    rows["no page by decisions an hour"][c] = "/".join(f"{sum(1 for x in L[b] if x is None)/len(L[b]):.3f}" for b in sorted(L))
    rows["decisions on a logs-kept page"][c] = f"{a(lambda s: s['logs_share']):.3f}"
    rows["pages a minute (+ reserve)"][c] = f"{a(lambda s: s['pages_per_min']):.2f} + {a(lambda s: s['reserve_per_min']):.2f}"
    rows["logs credits a minute"][c] = f"{a(lambda s: s['logs_per_min']):.1f}"
    rows["hourly rows of queued coins: page <=5 / <=15 min"][c] = f"{a(lambda s: s['hourly']['le300']):.2f} / {a(lambda s: s['hourly']['le900']):.2f}"
    rows["logs credits on coins already out of the queue"][c] = f"{a(lambda s: s['logs_idle_share']):.2f}"
OBS = {"decisions: page <=1 min": ".672", "decisions: page <=3 min": ".872 [.862,.881]", "decisions: page <=5 min": ".908 [.900,.916]",
       "decisions: no page <=15 min": ".062 [.056,.069]", "later decisions: no page": ".216",
       "<=3 min by decisions an hour (<20/20s/30s/40s/50+)": ".92/.89/.89/.88/.85", "no page by decisions an hour": ".020/.044/.052/.063/.090",
       "decisions on a logs-kept page": ">=.020 (>=150 trades), .039 (>100)", "pages a minute (+ reserve)": "6.72 (12-14), 6.08 (mean6), incl. reserve",
       "logs credits a minute": "33.1 (12-14), 43.2 (mean6)", "hourly rows of queued coins: page <=5 / <=15 min": "all hourly rows: .505 / .640 (6 h stats)",
       "logs credits on coins already out of the queue": "not measured"}
for k, v in rows.items():
    print(f"| {k} | {OBS[k]} | " + " | ".join(v[c] for c in cfgs) + " |")
