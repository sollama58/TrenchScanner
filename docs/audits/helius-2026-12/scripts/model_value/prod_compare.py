#!/usr/bin/env python3
"""The replica's base and all-Helius-dropped models against production's own stored seat scores,
on the test rows that carry seat scores (CandidateOutcome.seatScores). A sanity check that the
replica ranks about as well as the seats live did. Same metrics as evaluate.py, point values and
Wilson intervals for the top slices.
Usage: python -I prod_compare.py <ablation_preds*.npz>
"""
import math
import sys

import numpy as np

z = np.load(sys.argv[1], allow_pickle=True)
y, day = z["y"], z["day"]
mask = np.isfinite(z["seat_trees"].astype(float))
cands = {k: z[k] for k in ("p__base", "p__-allHelius", "seat_trees", "seat_linear", "seat_forest", "seat_blend", "score")}
days = sorted(set(day[mask]))


def auc(s, t):
    order = np.argsort(s, kind="mergesort")
    ss = s[order]
    _, inv, counts = np.unique(ss, return_inverse=True, return_counts=True)
    avg = np.cumsum(counts) - (counts - 1) / 2.0
    ranks = np.empty(len(s))
    ranks[order] = avg[inv]
    n1 = t.sum()
    n0 = len(t) - n1
    return (ranks[t == 1].sum() - n1 * (n1 + 1) / 2) / (n1 * n0)


def wilson(k, n, zz=1.96):
    p = k / n
    den = 1 + zz * zz / n
    c = (p + zz * zz / (2 * n)) / den
    h = zz * math.sqrt(p * (1 - p) / n + zz * zz / (4 * n * n)) / den
    return 100 * (c - h), 100 * (c + h)


print(f"rows with seat scores: {int(mask.sum())} of {len(y)}, wins {int(y[mask].sum())}\n")
print("| Scorer | mean daily AUC | top 5% 2x (wins/k) [Wilson] | top 20% 2x (wins/k) [Wilson] |")
print("|---|---:|---|---|")
for name, s_all in cands.items():
    s_all = s_all.astype(float)
    aucs, w5, k5, w20, k20 = [], 0, 0, 0, 0
    for d in days:
        i = np.where(mask & (day == d))[0]
        s, t = s_all[i], y[i]
        aucs.append(auc(s, t))
        o = np.argsort(-s, kind="mergesort")
        a = max(1, math.ceil(0.05 * len(s)))
        b = max(1, math.ceil(0.20 * len(s)))
        w5 += t[o[:a]].sum(); k5 += a; w20 += t[o[:b]].sum(); k20 += b
    lo5, hi5 = wilson(w5, k5)
    lo20, hi20 = wilson(w20, k20)
    print(f"| {name} | {np.mean(aucs):.3f} | {100 * w5 / k5:.1f}% ({int(w5)}/{k5}) [{lo5:.1f}-{hi5:.1f}] | "
          f"{100 * w20 / k20:.1f}% ({int(w20)}/{k20}) [{lo20:.1f}-{hi20:.1f}] |")
