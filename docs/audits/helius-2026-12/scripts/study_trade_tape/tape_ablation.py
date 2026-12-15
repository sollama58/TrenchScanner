#!/usr/bin/env python3
"""Trade-tape cut simulations on the model replica (findings/model_value: same rows, recipe, folds).

The wallet book (WalletRisk, rebuilt hourly from the trade tape's TokenWalletActivity rows over 30 days,
walletRiskJob.ts) feeds 16 market-learner inputs; recentBuyersRead (a live-tape count) is also left off
whenever the book is empty (liveTape.ts:573-580 returns null without a lookup). Each cut changes the
book, not the decided coin, so every decision row is touched, by degree. Treatments:

  thin(p_win, p_pres): the book keeps a share p_win of its win-side facts (wins, own 2x, Winner labels)
      and p_pres of its wallets (presence). Counts of labelled wallets are binomially thinned; shares
      among buyers are recomputed from the thinned counts; the win-score maxima lose their early-win
      part (80 + (v-80)*p_win above 80: with the market win rate under its 0.02 floor, winPoints sits at
      its 80 cap for nearly every wallet, riskScore.ts:197-205); recentBuyersOwn2xMean keeps its prior
      part (x*(0.5+0.5*p_win), inferred); presence counts are thinned and walletRiskTop10Max goes null
      when no top-10 holder is left scored.
  empty: every book input and recentBuyersRead null (the book is empty 30 days after the tape stops).

  "retrained": train and test rows both treated (steady state, the trainer refit on treated rows).
  "skew": only the test rows treated (models trained on a healthy book, served the cut one).

Usage: python -I tape_ablation.py <event_rows.jsonl> <feature_lists.json> <out_dir> [seeds]
Writes tape_preds.npz (evaluate.py-compatible) and tape_run.json. Aggregates only.
"""
import json
import sys
import time

import lightgbm as lgb
import numpy as np
import pandas as pd

rows_path, lists_path, out_dir = sys.argv[1:4]
SEEDS = [int(x) for x in (sys.argv[4] if len(sys.argv) > 4 else "1,2,3,4,5,6,7,8,9").split(",")]
MARKET = list(json.load(open(lists_path))["MARKET_LEARNER_FEATURE_NAMES"])

WIN_COUNTS = ["knownWinnerFirstBuyers", "winnerRecentBuyers", "winnerRecentSellers"]
CLEAN = ["cleanWinnerRecentBuyers", "cleanWinnerRecentShare", "cleanWinnerBuySolShare", "cleanWinnerNetShare",
         "cleanWinnerSellerShare", "cleanWinnerConvictionMax"]
WIN_SCORES = ["walletWinTop10Max", "walletWinFirstBuyersMean"]
PRES = ["walletRiskTop10Max", "walletRiskScoredTop10", "walletScoreRecentBuyersScored"]
BOOK = WIN_COUNTS + CLEAN + WIN_SCORES + ["walletWinHighSupplyPct", "recentBuyersOwn2xMean"] + PRES
BOOK_EMPTY = BOOK + ["recentBuyersRead"]
KOL_TIES = ["kolBundledPct", "bundledSupplyPct"]
assert all(f in MARKET for f in BOOK_EMPTY + KOL_TIES), [f for f in BOOK_EMPTY + KOL_TIES if f not in MARKET]

recs = []
with open(rows_path) as fh:
    for line in fh:
        r = json.loads(line)
        if not r["keep"]:
            continue
        f = r["features"]
        rec = {k: f.get(k) for k in MARKET}
        rec["_token"] = r["tokenId"]
        rec["_at"] = r["anchorAt"]
        rec["_lv"] = r["labelValue"]
        recs.append(rec)
df = pd.DataFrame(recs)
df["_at"] = pd.to_datetime(df["_at"], utc=True)
df = df.sort_values("_at").reset_index(drop=True)
df["_day"] = df["_at"].dt.strftime("%Y-%m-%d")
df["_y"] = (df["_lv"] > 0).astype(int)
for k in MARKET:
    df[k] = pd.to_numeric(df[k], errors="coerce").astype(float)
TEST_DAYS = sorted(df["_day"].unique())[-10:]
print("rows", len(df), "wins", int(df["_y"].sum()), "test days", TEST_DAYS[0], "..", TEST_DAYS[-1], flush=True)


def binom(x, p, rng):
    out = x.copy()
    m = x.notna() & (x > 0)
    out[m] = rng.binomial(x[m].round().astype(int).clip(lower=0), p).astype(float)
    return out


def thin(d, p_win, p_pres, seed):
    """A copy of `d` as the book would read with p_win of its win-side facts and p_pres of its wallets."""
    if p_win >= 1 and p_pres >= 1:
        return d
    rng = np.random.default_rng(seed)
    d = d.copy()
    n = d["recentBuyersRead"]
    w = d["cleanWinnerRecentBuyers"]
    w2 = binom(w, p_win, rng)
    ratio = np.where(w > 0, w2 / w.where(w > 0, 1), 1.0)
    d["cleanWinnerRecentBuyers"] = w2
    d["cleanWinnerRecentShare"] = np.where(n > 0, w2 / n.where(n > 0, 1), d["cleanWinnerRecentShare"])
    d["cleanWinnerBuySolShare"] = d["cleanWinnerBuySolShare"] * ratio
    # Clean winners selling: S = W - net*n (winnerFollow.ts:141), thinned on its own.
    s = (w - d["cleanWinnerNetShare"] * n).round().clip(lower=0)
    s2 = binom(s, p_win, rng)
    d["cleanWinnerNetShare"] = np.where(n > 0, (w2 - s2) / n.where(n > 0, 1), d["cleanWinnerNetShare"])
    sratio = np.where(s > 0, s2 / s.where(s > 0, 1), 1.0)
    d["cleanWinnerSellerShare"] = d["cleanWinnerSellerShare"] * sratio
    d.loc[w2 == 0, "cleanWinnerConvictionMax"] = np.nan
    for k in WIN_COUNTS:
        d[k] = binom(d[k], p_win, rng)
    d["walletWinHighSupplyPct"] = d["walletWinHighSupplyPct"] * p_win
    for k in WIN_SCORES:
        v = d[k]
        d[k] = np.where(v > 80, 80 + (v - 80) * p_win, v)
    d["recentBuyersOwn2xMean"] = d["recentBuyersOwn2xMean"] * (0.5 + 0.5 * p_win)
    sc = binom(d["walletRiskScoredTop10"], p_pres, rng)
    d["walletRiskScoredTop10"] = sc
    d.loc[sc == 0, "walletRiskTop10Max"] = np.nan
    d["walletScoreRecentBuyersScored"] = binom(d["walletScoreRecentBuyersScored"], p_pres, rng)
    return d


def empty(d, extra=()):
    d = d.copy()
    for k in list(BOOK_EMPTY) + list(extra):
        d[k] = np.nan
    return d


# name -> (train transform, test transform)
CONFIGS = {
    "base": (None, None),
    "A newest off: thin win 0.4, pres 0.9 (retrained)": (lambda d: thin(d, 0.4, 0.9, 11), lambda d: thin(d, 0.4, 0.9, 12)),
    "A newest off: thin win 0.4, pres 0.9 (skew)": (None, lambda d: thin(d, 0.4, 0.9, 12)),
    "share 0.5: thin win 0.5, pres 0.5 (retrained)": (lambda d: thin(d, 0.5, 0.5, 13), lambda d: thin(d, 0.5, 0.5, 14)),
    "D day 15: thin win 0.25, pres 0.5 (skew)": (None, lambda d: thin(d, 0.25, 0.5, 15)),
    "D book empty (skew)": (None, empty),
    "D book empty (retrained)": (empty, empty),
    "D book empty + KOL ties (retrained)": (lambda d: empty(d, KOL_TIES), lambda d: empty(d, KOL_TIES)),
}

HALF_LIFE_D = 14.0
RUN_W = 0.5
PARAMS = dict(
    objective="binary", learning_rate=0.05, max_depth=3, num_leaves=8, min_data_in_leaf=30,
    min_sum_hessian_in_leaf=1.0, lambda_l2=1.0, bagging_fraction=0.8, bagging_freq=1,
    feature_fraction=0.8, max_bin=32, verbose=-1, num_threads=1, use_missing=True,
)


def weights(sub):
    newest = sub["_at"].max()
    age_d = (newest - sub["_at"]).dt.total_seconds() / 86400.0
    w = 0.5 ** (age_d / HALF_LIFE_D)
    run = np.where(sub["_y"] == 1, 1 + RUN_W * np.maximum(0, sub["_lv"] - 1), 1.0)
    return (w * run).to_numpy()


def fit_predict(train, test, seeds):
    train = train.sort_values("_at")
    cut = int(len(train) * 0.8)
    valid = train.iloc[cut:]
    fit = train.iloc[:cut]
    fit = fit[~fit["_token"].isin(set(valid["_token"]))]
    wf, wv = weights(fit), weights(valid)
    preds = np.zeros(len(test))
    for s in seeds:
        p = dict(PARAMS, seed=s, bagging_seed=s, feature_fraction_seed=s, data_random_seed=s)
        dtr = lgb.Dataset(fit[MARKET], fit["_y"], weight=wf, free_raw_data=False)
        dva = lgb.Dataset(valid[MARKET], valid["_y"], weight=wv, reference=dtr)
        m = lgb.train(p, dtr, num_boost_round=300, valid_sets=[dva], callbacks=[lgb.early_stopping(30, verbose=False)])
        preds += m.predict(test[MARKET], num_iteration=m.best_iteration or None)
    return preds / len(seeds)


preds = {k: [] for k in CONFIGS}
t0 = time.time()
cache = {}
for d in TEST_DAYS:
    test = df[df["_day"] == d]
    train = df[(df["_at"] < pd.Timestamp(d, tz="UTC")) & (~df["_token"].isin(set(test["_token"])))]
    for name, (ftr, fte) in CONFIGS.items():
        tr = train if ftr is None else ftr(train)
        te = test if fte is None else fte(test)
        key = (id(ftr),)
        preds[name].append(fit_predict(tr, te, SEEDS))
    print(d, len(test), f"{time.time() - t0:.0f}s", flush=True)

order = pd.concat([df[df["_day"] == d] for d in TEST_DAYS])
nan = np.full(len(order), np.nan)
np.savez_compressed(
    f"{out_dir}/tape_preds.npz",
    y=order["_y"].to_numpy(), day=order["_day"].to_numpy(), lv=order["_lv"].to_numpy(),
    score=nan, seat_trees=nan, seat_linear=nan, seat_forest=nan, seat_blend=nan,
    **{"p__" + k: np.concatenate(v) for k, v in preds.items()},
)

# Fixed-cutoff view: the base model's per-day 95th / 80th percentile as the cutoff; how many rows each
# treatment passes there and their 2x rate (alert volume and precision at an unchanged cutoff).
y = order["_y"].to_numpy()
day = order["_day"].to_numpy()
base = np.concatenate(preds["base"])
fixed = {}
for name in CONFIGS:
    p = np.concatenate(preds[name])
    out = {}
    for q in (0.95, 0.80):
        passed = wins = base_passed = 0
        for d in TEST_DAYS:
            m = day == d
            thr = np.quantile(base[m], q)
            sel = p[m] >= thr
            passed += int(sel.sum()); wins += int(y[m][sel].sum())
            base_passed += int((base[m] >= thr).sum())
        out[f"q{int(q*100)}"] = dict(passed=passed, base_passed=base_passed, wins=wins)
    fixed[name] = out
json.dump(dict(test_days=TEST_DAYS, seeds=SEEDS, book=BOOK_EMPTY, kol_ties=KOL_TIES, fixed_cutoff=fixed),
          open(f"{out_dir}/tape_run.json", "w"), indent=1)
print(json.dumps(fixed, indent=1))
print("done", f"{time.time() - t0:.0f}s")
