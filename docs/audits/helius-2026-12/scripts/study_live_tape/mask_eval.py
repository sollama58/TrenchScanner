#!/usr/bin/env python3
"""Metrics for mask_run.py's predictions: per scenario against its reference (base, or cs_base for the curve-stress
ones), the drop (reference - scenario; positive = the cut hurts) in mean daily AUC and the pooled 2x rate in each
day's top 5% / top 20%. Intervals: 1,000 paired bootstrap draws of test rows within each day, the same draws for
both models, pooled over the 3 mask draws (so they carry the mask-draw variation too). Wilson 95% for the absolute
top-k rates. Strata: today's curve tape present/absent (AUC and top 20% ranked within the stratum each day).
Usage: python3 -I mask_eval.py <mask_out dir>"""
import json, math, sys, glob, os
import numpy as np
D = sys.argv[1]
meta = json.load(open(f"{D}/mask_meta.json"))
y = np.array(meta["y"]); day = np.array(meta["day"]); curve = np.array(meta["curve"]).astype(bool)
days = meta["test_days"]
idx = {d: np.where(day == d)[0] for d in days}
rng = np.random.default_rng(7); B = 1000
draws = [{d: rng.integers(0, len(idx[d]), len(idx[d])) for d in days} for _ in range(B)]

def auc(s, t):
    n1 = t.sum(); n0 = len(t) - n1
    if n1 == 0 or n0 == 0: return float("nan")
    o = np.argsort(s, kind="mergesort"); ss = s[o]
    _, inv, cnt = np.unique(ss, return_inverse=True, return_counts=True)
    r = np.empty(len(s)); r[o] = (np.cumsum(cnt) - (cnt - 1) / 2.0)[inv]
    return (r[t == 1].sum() - n1 * (n1 + 1) / 2) / (n1 * n0)

def topk(s, t, share):
    k = max(1, math.ceil(share * len(s))); o = np.argsort(-s, kind="mergesort")[:k]
    return t[o].sum(), k

def metrics(p, sel=None, dr=None):
    aucs, w5, k5, w20, k20 = [], 0, 0, 0, 0
    for d in days:
        ii = idx[d] if dr is None else idx[d][dr[d]]
        if sel is not None: ii = ii[sel[ii]]
        if len(ii) < 5: continue
        s, t = p[ii], y[ii]
        aucs.append(auc(s, t))
        a, b = topk(s, t, 0.05); w5 += a; k5 += b
        a, b = topk(s, t, 0.20); w20 += a; k20 += b
    return np.array([np.nanmean(aucs), w5 / k5, w20 / k20]), (w5, k5, w20, k20)

def wilson(k, n, z=1.96):
    p = k / n; den = 1 + z * z / n; c = (p + z * z / (2 * n)) / den
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return c - h, c + h

preds = {}
for f in sorted(glob.glob(f"{D}/pred_*.npy")):
    name, dr = os.path.basename(f)[5:-4].rsplit("_", 1)
    preds.setdefault(name, {})[int(dr)] = np.load(f)
REF = lambda n: "cs_base" if n.startswith("cs_") and n != "cs_base" else "base"
rows = []
for name in preds:
    if name == "base": continue
    ref = REF(name)
    if ref not in preds: continue
    for stratum, sel in (("all", None), ("curve present", curve), ("curve absent", ~curve)):
        pts, boots = [], []
        for dr, p in preds[name].items():
            q = preds[ref].get(dr, preds[ref].get(0))
            m0, _ = metrics(q, sel); m1, cnt = metrics(p, sel)
            pts.append((m0 - m1, m1, cnt))
            for b in range(B):
                boots.append(metrics(q, sel, draws[b])[0] - metrics(p, sel, draws[b])[0])
        boots = np.array(boots)
        dmean = np.mean([x[0] for x in pts], axis=0); abs_m = np.mean([x[1] for x in pts], axis=0)
        w5 = sum(x[2][0] for x in pts); k5 = sum(x[2][1] for x in pts); w20 = sum(x[2][2] for x in pts); k20 = sum(x[2][3] for x in pts)
        lo = np.nanpercentile(boots, 2.5, axis=0); hi = np.nanpercentile(boots, 97.5, axis=0)
        rows.append(dict(scenario=name, ref=ref, stratum=stratum, auc=abs_m[0], p5=abs_m[1], p20=abs_m[2],
                         p5_wilson=wilson(w5 / len(pts), k5 / len(pts)), p20_wilson=wilson(w20 / len(pts), k20 / len(pts)), k5=k5 // len(pts), k20=k20 // len(pts),
                         d_auc=dmean[0], d_auc_ci=(lo[0], hi[0]), d_p5=100 * dmean[1], d_p5_ci=(100 * lo[1], 100 * hi[1]),
                         d_p20=100 * dmean[2], d_p20_ci=(100 * lo[2], 100 * hi[2]),
                         per_draw_p5=[round(float(100 * x[0][1]), 1) for x in pts]))
    print(name, "done", flush=True)
json.dump(rows, open(f"{D}/mask_eval.json", "w"), default=float)
base_m, bc = metrics(preds["base"][0])
print(f"\nbase (3-seed bag): AUC {base_m[0]:.3f}, top 5% {100*base_m[1]:.1f}% ({bc[0]}/{bc[1]}) [{100*wilson(bc[0],bc[1])[0]:.1f}-{100*wilson(bc[0],bc[1])[1]:.1f}], top 20% {100*base_m[2]:.1f}% ({bc[2]}/{bc[3]})")
if "cs_base" in preds:
    print("cs_base per draw (vs base): ", [ (round(float(metrics(preds['base'][0])[0][0]-metrics(p)[0][0]),4), round(100*float(metrics(preds['base'][0])[0][1]-metrics(p)[0][1]),1)) for p in preds['cs_base'].values()])
print("\n| scenario | vs | stratum | AUC | top 5% 2x [Wilson] | top 20% 2x [Wilson] | AUC drop [95%] | top-5% drop, pts [95%] | top-20% drop, pts [95%] | top-5% drop per mask draw |")
print("|---|---|---|---|---|---|---|---|---|---|")
for r in rows:
    print(f"| {r['scenario']} | {r['ref']} | {r['stratum']} | {r['auc']:.3f} | {100*r['p5']:.1f}% [{100*r['p5_wilson'][0]:.1f}-{100*r['p5_wilson'][1]:.1f}] (k={r['k5']}) | "
          f"{100*r['p20']:.1f}% [{100*r['p20_wilson'][0]:.1f}-{100*r['p20_wilson'][1]:.1f}] | {r['d_auc']:+.4f} [{r['d_auc_ci'][0]:+.4f}, {r['d_auc_ci'][1]:+.4f}] | "
          f"{r['d_p5']:+.1f} [{r['d_p5_ci'][0]:+.1f}, {r['d_p5_ci'][1]:+.1f}] | {r['d_p20']:+.1f} [{r['d_p20_ci'][0]:+.1f}, {r['d_p20_ci'][1]:+.1f}] | {r['per_draw_p5']} |")
