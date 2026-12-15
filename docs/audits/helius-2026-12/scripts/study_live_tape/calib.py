#!/usr/bin/env python3
"""Prints the simulator's calibration against the measured targets. Usage: python3 -I calib.py '<json params>'"""
import json, sys
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from tapesim import simulate, summarize
kw = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
s = summarize(*simulate(**kw))
OBS_HIST = {"0-15": .340, "15-30": .173, "30-60": .165, "60-90": .100, "90-120": .046, "120-180": .062, "180-240": .026, "240-301": .012, "301-901": .024, "none": .051}
print("first-decision age histogram  sim / observed (export, 4,760 first decisions)")
print("  " + " | ".join(f"{k} {s['first_hist'][k]:.3f}/{OBS_HIST[k]:.3f}" for k in OBS_HIST))
print(f"later decisions: <=3m {s['later']['le180']:.3f} (obs .608)  5-15m {s['later']['le900']-s['later']['le300']:.3f} (obs .120)  none {s['later']['none']:.3f} (obs .216)")
print(f"all decisions: <=1m {s['all']['le60']:.3f} (obs .672)  <=3m {s['all']['le180']:.3f} (obs .872)  <=5m {s['all']['le300']:.3f} (obs .908)  none {s['all']['none']:.3f} (obs .062)")
print("load bucket <=3m sim:", s["load_le180"], " obs {0:.917, 20:.894, 30:.887, 40:.876, 50:.845}")
print("load bucket none sim:", s["load_none"], " obs {0:.020, 20:.044, 30:.052, 40:.063, 50:.090}")
print(f"pages/min {s['pages_per_min']:.2f} (12-14 6.72, mean6 6.08)  reserve/min {s['reserve_per_min']:.2f}  logs credits/min {s['logs_per_min']:.1f} (12-14 33.1, mean6 43.2)")
print(f"credits/day {s['credits_per_day']:.0f} (12-14 144,404; mean6 149,845)")
print(f"17h: queue {s['queue_17']:.1f} (hb >=~41) capped {s['capped_17']:.1f} (hb 31) logs covered {s['logs_cov_17']:.1f} (hb 6) fromLogs {s['fromlogs_17']:.1f} (hb 5) pages {s['pages_17']:.1f} (hb 9) map {s['map_17']:.0f} (hb 167)")
print(f"hourly rows of queued coins: <=5m {s['hourly']['le300']:.3f} <=15m {s['hourly']['le900']:.3f}")
