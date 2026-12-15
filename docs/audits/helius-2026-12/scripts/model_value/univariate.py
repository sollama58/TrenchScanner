#!/usr/bin/env python3
"""Single-input AUC of each Helius-backed market learner input on the kept training rows.

AUC on the rows where the input is present (direction-free: max(AUC, 1-AUC) is NOT taken; a value
under 0.5 means higher reads go with fewer 2x). 95% interval from 500 bootstrap draws.
Usage: python -I univariate.py <event_rows.jsonl> <feature_lists.json>
"""
import json
import sys

import numpy as np

sys.path.insert(0, __file__.rsplit("/", 1)[0])
from families import HELIUS_PURE, family_of  # noqa: E402

rows_path, lists_path = sys.argv[1:3]
M = json.load(open(lists_path))["MARKET_LEARNER_FEATURE_NAMES"]
names = [n for n in M if family_of(n) in HELIUS_PURE + ["holderList", "devLaunch"]]
X = {n: [] for n in names}
y = []
for line in open(rows_path):
    r = json.loads(line)
    if not r["keep"]:
        continue
    f = r["features"]
    y.append(1 if (r["labelValue"] or 0) > 0 else 0)
    for n in names:
        v = f.get(n)
        X[n].append(np.nan if v is None else float(v))
y = np.array(y)
rng = np.random.default_rng(3)


def auc(s, t):
    order = np.argsort(s, kind="mergesort")
    ss = s[order]
    _, inv, counts = np.unique(ss, return_inverse=True, return_counts=True)
    avg = np.cumsum(counts) - (counts - 1) / 2.0
    ranks = np.empty(len(s))
    ranks[order] = avg[inv]
    n1 = t.sum()
    n0 = len(t) - n1
    return (ranks[t == 1].sum() - n1 * (n1 + 1) / 2) / (n1 * n0) if n1 and n0 else np.nan


out = []
for n in names:
    x = np.array(X[n])
    m = np.isfinite(x)
    if m.sum() < 200:
        out.append((n, int(m.sum()), np.nan, np.nan, np.nan))
        continue
    s, t = x[m], y[m]
    a = auc(s, t)
    bs = []
    for _ in range(500):
        i = rng.integers(0, len(s), len(s))
        bs.append(auc(s[i], t[i]))
    out.append((n, int(m.sum()), a, np.nanpercentile(bs, 2.5), np.nanpercentile(bs, 97.5)))

print("| Input | family | present rows | AUC [95%] |")
print("|---|---|---:|---|")
for n, cnt, a, lo, hi in sorted(out, key=lambda r: -abs((r[2] if np.isfinite(r[2]) else 0.5) - 0.5)):
    print(f"| {n} | {family_of(n)} | {cnt} | {a:.3f} [{lo:.3f}-{hi:.3f}] |")
