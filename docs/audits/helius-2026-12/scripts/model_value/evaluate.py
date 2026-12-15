#!/usr/bin/env python3
"""Metrics and paired-bootstrap intervals for the ablation predictions (ablation_preds.npz).

Per test day: AUC, precision in the top 5% and top 20% of that day's scores (k = ceil(share*n)).
Pooled: mean of the daily AUCs; precision = wins among all days' top-k / sum of k (the feed alerts
each day's top slice). Intervals: 2,000 bootstrap draws of test rows within each day (stratified by
day); a drop (base - ablation) is computed on the same draw for both models (paired). Absolute
precision also gets a Wilson 95% interval. Seed noise: base(seeds 1-3) against base(seeds 4-6).
Usage: python -I evaluate.py <ablation_preds.npz> <out.json>
"""
import json
import math
import sys

import numpy as np

z = np.load(sys.argv[1], allow_pickle=True)
out_path = sys.argv[2]
y, day = z["y"], z["day"]
configs = [k[3:] for k in z.files if k.startswith("p__")]
P = {c: z["p__" + c] for c in configs}
for ref in ("score", "seat_trees", "seat_linear", "seat_forest", "seat_blend"):
    v = z[ref].astype(float)
    if np.isfinite(v).mean() > 0.95:
        P["prod:" + ref] = np.where(np.isfinite(v), v, np.nanmin(v) - 1)
days = sorted(set(day))
idx = {d: np.where(day == d)[0] for d in days}
rng = np.random.default_rng(7)
B = 2000


def auc(s, t):
    order = np.argsort(s, kind="mergesort")
    s_sorted = s[order]
    ranks = np.empty(len(s), dtype=float)
    # average ranks for ties
    _, inv, counts = np.unique(s_sorted, return_inverse=True, return_counts=True)
    cum = np.cumsum(counts)
    avg = cum - (counts - 1) / 2.0
    ranks[order] = avg[inv]
    n1 = t.sum()
    n0 = len(t) - n1
    if n1 == 0 or n0 == 0:
        return float("nan")
    return (ranks[t == 1].sum() - n1 * (n1 + 1) / 2) / (n1 * n0)


def topk(s, t, share):
    k = max(1, math.ceil(share * len(s)))
    # stable tie-break: random jitter is avoided; argsort descending
    o = np.argsort(-s, kind="mergesort")[:k]
    return t[o].sum(), k


def wilson(k, n, zz=1.96):
    if n == 0:
        return (float("nan"), float("nan"))
    p = k / n
    den = 1 + zz * zz / n
    c = (p + zz * zz / (2 * n)) / den
    h = zz * math.sqrt(p * (1 - p) / n + zz * zz / (4 * n * n)) / den
    return (c - h, c + h)


def metrics(s_by_day, t_by_day):
    aucs, w5, k5, w20, k20 = [], 0, 0, 0, 0
    per = {}
    for d in days:
        s, t = s_by_day[d], t_by_day[d]
        a = auc(s, t)
        a5, n5 = topk(s, t, 0.05)
        a20, n20 = topk(s, t, 0.20)
        aucs.append(a)
        w5 += a5; k5 += n5; w20 += a20; k20 += n20
        per[d] = (a, a5, n5, a20, n20)
    return float(np.nanmean(aucs)), w5, k5, w20, k20, per


base_by_day = {c: {d: P[c][idx[d]] for d in days} for c in P}
t_by_day = {d: y[idx[d]] for d in days}
point = {c: metrics(base_by_day[c], t_by_day) for c in P}

# Bootstrap draws (same draws for all configs -> paired).
draws = [{d: rng.integers(0, len(idx[d]), len(idx[d])) for d in days} for _ in range(B)]
boot = {c: np.zeros((B, 3)) for c in P}
for b, dr in enumerate(draws):
    tb = {d: t_by_day[d][dr[d]] for d in days}
    for c in P:
        sb = {d: base_by_day[c][d][dr[d]] for d in days}
        a, w5, k5, w20, k20, _ = metrics(sb, tb)
        boot[c][b] = (a, w5 / k5, w20 / k20)

res = {"days": days, "n_rows": int(len(y)), "wins": int(y.sum()), "base_rate": float(y.mean()), "configs": {}}
for c in P:
    a, w5, k5, w20, k20, per = point[c]
    bb = boot[c]
    entry = {
        "auc": a, "auc_ci": [float(np.nanpercentile(bb[:, 0], 2.5)), float(np.nanpercentile(bb[:, 0], 97.5))],
        "p5": w5 / k5, "p5_k": [int(w5), int(k5)], "p5_wilson": wilson(w5, k5),
        "p20": w20 / k20, "p20_k": [int(w20), int(k20)], "p20_wilson": wilson(w20, k20),
        "per_day": {d: {"auc": per[d][0], "p5": [int(per[d][1]), int(per[d][2])], "p20": [int(per[d][3]), int(per[d][4])]} for d in days},
    }
    if c != "base" and "base" in P:
        dif = boot["base"] - bb  # positive = the family helps
        pa, _, pk5, pw20, pk20, _ = point["base"]
        entry["drop"] = {
            "auc": point["base"][0] - a,
            "auc_ci": [float(np.nanpercentile(dif[:, 0], 2.5)), float(np.nanpercentile(dif[:, 0], 97.5))],
            "p5_pts": 100 * (point["base"][1] / point["base"][2] - w5 / k5),
            "p5_ci": [100 * float(np.percentile(dif[:, 1], 2.5)), 100 * float(np.percentile(dif[:, 1], 97.5))],
            "p20_pts": 100 * (point["base"][3] / point["base"][4] - w20 / k20),
            "p20_ci": [100 * float(np.percentile(dif[:, 2], 2.5)), 100 * float(np.percentile(dif[:, 2], 97.5))],
            "days_auc_lower": int(sum(1 for d in days if point["base"][5][d][0] > per[d][0])),
        }
    res["configs"][c] = entry
json.dump(res, open(out_path, "w"), indent=1)

print(f"test rows {len(y)}, wins {int(y.sum())} ({100 * y.mean():.1f}%), days {days[0]}..{days[-1]}\n")
print("| Config | AUC [95%] | top 5% 2x rate (wins/k) [Wilson] | top 20% 2x rate [Wilson] | dAUC (base-cfg) [95%] | d top5% pts [95%] | d top20% pts [95%] | days AUC lower |")
print("|---|---|---|---|---|---|---|---:|")
for c in P:
    e = res["configs"][c]
    row = (f"| {c} | {e['auc']:.3f} [{e['auc_ci'][0]:.3f}-{e['auc_ci'][1]:.3f}] | "
           f"{100 * e['p5']:.1f}% ({e['p5_k'][0]}/{e['p5_k'][1]}) [{100 * e['p5_wilson'][0]:.1f}-{100 * e['p5_wilson'][1]:.1f}] | "
           f"{100 * e['p20']:.1f}% ({e['p20_k'][0]}/{e['p20_k'][1]}) [{100 * e['p20_wilson'][0]:.1f}-{100 * e['p20_wilson'][1]:.1f}] | ")
    if "drop" in e:
        dd = e["drop"]
        row += (f"{dd['auc']:+.4f} [{dd['auc_ci'][0]:+.4f}, {dd['auc_ci'][1]:+.4f}] | "
                f"{dd['p5_pts']:+.1f} [{dd['p5_ci'][0]:+.1f}, {dd['p5_ci'][1]:+.1f}] | "
                f"{dd['p20_pts']:+.1f} [{dd['p20_ci'][0]:+.1f}, {dd['p20_ci'][1]:+.1f}] | {dd['days_auc_lower']}/{len(days)} |")
    else:
        row += " | | | |"
    print(row)
