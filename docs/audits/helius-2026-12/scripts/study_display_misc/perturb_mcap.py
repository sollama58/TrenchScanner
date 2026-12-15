#!/usr/bin/env python3
"""MintSupplies TTL study: the market-cap inputs read a stale supply on a share of rows.

Reuses the replica of findings/model_value/ablation.py (same rows, inputs, GBDT settings, weights,
walk-forward 12-06..12-15, token-disjoint folds). A stale supply (a burn inside the TTL) reads the
cap high by delta: mcapUsd and decisionMcapUsd x (1+delta), netFlow5mToMcap and jup5mVolumeToMcap
/ (1+delta). delta is drawn from the measured changes of implied supply between a coin's rows
(supply_deltas.json, supply_ratio.py). Shares of rows hit:
  ttl5  0.5%  (45% quote-priced share x 1.03% supply-change rate over 5-15 min: an upper bound for 5 min)
  ttl15 1.5%  (45% x 2.75% over 15-60 min, rounded up: an upper bound for 15 min)
  stress 10%  (sensitivity only)
Modes: "both" perturbs train and test rows (steady state once shipped); "serve" test rows only
(the first weeks: the stored rows were read fresh, the live ones stale).
Usage: venv/bin/python -I perturb_mcap.py <event_rows.jsonl> <feature_lists.json> <out_dir> [seeds]
"""
import json, sys, time
import numpy as np, pandas as pd, lightgbm as lgb

rows_path, lists_path, out_dir = sys.argv[1:4]
SEEDS = [int(x) for x in (sys.argv[4] if len(sys.argv) > 4 else "1,2,3").split(",")]
MARKET = list(json.load(open(lists_path))["MARKET_LEARNER_FEATURE_NAMES"])
DELTAS = np.array(json.load(open(out_dir + "/supply_deltas.json")))
recs = []
with open(rows_path) as fh:
    for line in fh:
        r = json.loads(line)
        if not r["keep"]: continue
        f = r["features"]
        rec = {k: f.get(k) for k in MARKET}
        rec.update(_token=r["tokenId"], _at=r["anchorAt"], _lv=r["labelValue"])
        recs.append(rec)
df = pd.DataFrame(recs)
df["_at"] = pd.to_datetime(df["_at"], utc=True)
df = df.sort_values("_at").reset_index(drop=True)
df["_day"] = df["_at"].dt.strftime("%Y-%m-%d")
df["_y"] = (df["_lv"] > 0).astype(int)
for k in MARKET: df[k] = pd.to_numeric(df[k], errors="coerce").astype(float)
TEST_DAYS = sorted(df["_day"].unique())[-10:]
print("rows", len(df), "test days", TEST_DAYS[0], TEST_DAYS[-1], flush=True)

CAP_UP = [c for c in ("mcapUsd", "decisionMcapUsd") if c in MARKET]
CAP_DOWN = [c for c in ("netFlow5mToMcap", "jup5mVolumeToMcap") if c in MARKET]
print("perturbed inputs:", CAP_UP, CAP_DOWN)

def perturbed(frame, share, seed):
    rng = np.random.default_rng(seed)
    out = frame.copy()
    hit = rng.random(len(out)) < share
    d = rng.choice(DELTAS, size=len(out))
    for c in CAP_UP: out.loc[hit, c] = out.loc[hit, c] * (1 + d[hit])
    for c in CAP_DOWN: out.loc[hit, c] = out.loc[hit, c] / (1 + d[hit])
    return out, int(hit.sum())

def weights(sub):
    newest = sub["_at"].max()
    age_d = (newest - sub["_at"]).dt.total_seconds() / 86400.0
    w = 0.5 ** (age_d / 14.0)
    run = np.where(sub["_y"] == 1, 1 + 0.5 * np.maximum(0, sub["_lv"] - 1), 1.0)
    return (w * run).to_numpy()

PARAMS = dict(objective="binary", learning_rate=0.05, max_depth=3, num_leaves=8, min_data_in_leaf=30,
              min_sum_hessian_in_leaf=1.0, lambda_l2=1.0, bagging_fraction=0.8, bagging_freq=1,
              feature_fraction=0.8, max_bin=32, verbose=-1, num_threads=1, use_missing=True)

def fit_predict(train, test):
    train = train.sort_values("_at")
    cut = int(len(train) * 0.8)
    valid = train.iloc[cut:]
    fit = train.iloc[:cut]
    fit = fit[~fit["_token"].isin(set(valid["_token"]))]
    preds = np.zeros(len(test))
    for s in SEEDS:
        p = dict(PARAMS, seed=s, bagging_seed=s, feature_fraction_seed=s, data_random_seed=s)
        dtr = lgb.Dataset(fit[MARKET], fit["_y"], weight=weights(fit), free_raw_data=False)
        dva = lgb.Dataset(valid[MARKET], valid["_y"], weight=weights(valid), reference=dtr)
        m = lgb.train(p, dtr, num_boost_round=300, valid_sets=[dva], callbacks=[lgb.early_stopping(30, verbose=False)])
        preds += m.predict(test[MARKET], num_iteration=m.best_iteration or None)
    return preds / len(SEEDS)

CONFIGS = {"base": None, "ttl5/both": (0.005, "both"),
           "ttl15/both": (0.015, "both"), "ttl15/serve": (0.015, "serve"),
           "stress10/both": (0.10, "both")}
preds = {k: [] for k in CONFIGS}
hits = {k: 0 for k in CONFIGS}
t0 = time.time()
for i, d in enumerate(TEST_DAYS):
    test = df[df["_day"] == d]
    train = df[(df["_at"] < pd.Timestamp(d, tz="UTC")) & (~df["_token"].isin(set(test["_token"])))]
    for name, cfg in CONFIGS.items():
        tr, te = train, test
        if cfg:
            share, mode = cfg
            te, h = perturbed(test, share, 100 + i)
            hits[name] += h
            if mode == "both": tr, _ = perturbed(train, share, 200 + i)
        preds[name].append(fit_predict(tr, te))
    print(d, f"{time.time() - t0:.0f}s", flush=True)
order = pd.concat([df[df["_day"] == d] for d in TEST_DAYS])
nan = np.full(len(order), np.nan)
np.savez_compressed(out_dir + "/perturb_mcap_preds.npz", y=order["_y"].to_numpy(), day=order["_day"].to_numpy(),
                    lv=order["_lv"].to_numpy(), score=nan, seat_trees=nan, seat_linear=nan, seat_forest=nan, seat_blend=nan,
                    **{"p__" + k: np.concatenate(v) for k, v in preds.items()})
json.dump({"test_rows_hit": hits, "seeds": SEEDS}, open(out_dir + "/perturb_mcap_meta.json", "w"), indent=1)
print("test rows hit", hits, "done", f"{time.time() - t0:.0f}s")
