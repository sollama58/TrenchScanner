#!/usr/bin/env python3
"""Walk-forward family ablation on the trainer's event rows (prep_rows.mts output).

Mirrors the production GBDT defaults (packages/core/src/curation/boosting.ts:177-196): depth 3,
lr 0.05, <=300 trees, min leaf 30, l2 1, row/feature sample 0.8, 32 bins, early stopping on the
newest 20% of the training slice (token-disjoint) with patience 30, a 3-seed bag; inputs
MARKET_LEARNER_FEATURE_NAMES (boosting.ts:1090); label isWin = labelValue > 0 (labels.ts:338);
row weight = recency half-life 14 d x run weight 0.5/doubling (trainer.ts:140-160, env.ts:993,1066).

Folds: each test day d in TEST_DAYS; train on kept rows anchored before d, minus tokens that
appear on d. Metrics on d's rows: AUC, precision in the top 5% and top 20% of scores.
Usage: python -I ablation.py <event_rows.jsonl> <feature_lists.json> <out_dir>
Writes per-config predictions (npz) and a results JSON. Aggregates only.
"""
import json
import sys
import time

import lightgbm as lgb
import numpy as np
import pandas as pd

sys.path.insert(0, __file__.rsplit("/", 1)[0])
from families import FAMILIES, HELIUS_PURE, family_of  # noqa: E402

rows_path, lists_path, out_dir = sys.argv[1:4]
SEED_SETS = [[int(x) for x in g.split(",")] for g in (sys.argv[4] if len(sys.argv) > 4 else "1,2,3").split(";")]
TAG = sys.argv[5] if len(sys.argv) > 5 else ""
lists = json.load(open(lists_path))
MARKET = list(lists["MARKET_LEARNER_FEATURE_NAMES"])

recs = []
with open(rows_path) as fh:
    for line in fh:
        r = json.loads(line)
        if not r["keep"]:
            continue
        f = r["features"]
        rec = {k: f.get(k) for k in MARKET}
        rec["_id"] = r["id"]
        rec["_token"] = r["tokenId"]
        rec["_at"] = r["anchorAt"]
        rec["_lv"] = r["labelValue"]
        rec["_h2"] = r["hit2xIn15m"]
        rec["_score"] = r.get("score")
        ss = r.get("seatScores") or {}
        for k in ("trees", "linear", "forest", "blend"):
            rec["_seat_" + k] = ss.get(k)
        recs.append(rec)
df = pd.DataFrame(recs)
df["_at"] = pd.to_datetime(df["_at"], utc=True)
df = df.sort_values("_at").reset_index(drop=True)
df["_day"] = df["_at"].dt.strftime("%Y-%m-%d")
df["_y"] = (df["_lv"] > 0).astype(int)
for k in MARKET:
    df[k] = pd.to_numeric(df[k], errors="coerce").astype(float)
print("rows", len(df), "wins", int(df["_y"].sum()), "label agrees with hit2xIn15m:",
      float((df["_y"] == df["_h2"].fillna(False).astype(int)).mean()))

TEST_DAYS = sorted(df["_day"].unique())[-10:]
print("test days", TEST_DAYS)

HALF_LIFE_D = 14.0
RUN_W = 0.5


def weights(sub):
    newest = sub["_at"].max()
    age_d = (newest - sub["_at"]).dt.total_seconds() / 86400.0
    w = 0.5 ** (age_d / HALF_LIFE_D)
    run = np.where(sub["_y"] == 1, 1 + RUN_W * np.maximum(0, sub["_lv"] - 1), 1.0)
    return (w * run).to_numpy()


PARAMS = dict(
    objective="binary", learning_rate=0.05, max_depth=3, num_leaves=8, min_data_in_leaf=30,
    min_sum_hessian_in_leaf=1.0, lambda_l2=1.0, bagging_fraction=0.8, bagging_freq=1,
    feature_fraction=0.8, max_bin=32, verbose=-1, num_threads=4, use_missing=True,
)


def fit_predict(train, test, feats, seeds):
    train = train.sort_values("_at")
    cut = int(len(train) * 0.8)
    valid = train.iloc[cut:]
    vtok = set(valid["_token"])
    fit = train.iloc[:cut]
    fit = fit[~fit["_token"].isin(vtok)]
    wf, wv = weights(fit), weights(valid)
    preds = np.zeros(len(test))
    trees = []
    for s in seeds:
        p = dict(PARAMS, seed=s, bagging_seed=s, feature_fraction_seed=s, data_random_seed=s)
        dtr = lgb.Dataset(fit[feats], fit["_y"], weight=wf, free_raw_data=False)
        dva = lgb.Dataset(valid[feats], valid["_y"], weight=wv, reference=dtr)
        m = lgb.train(p, dtr, num_boost_round=300, valid_sets=[dva],
                      callbacks=[lgb.early_stopping(30, verbose=False)])
        trees.append(m.best_iteration or 300)
        preds += m.predict(test[feats], num_iteration=m.best_iteration or None)
    return preds / len(seeds), trees


def fam_feats(names):
    out = []
    for n in MARKET:
        if family_of(n) in names:
            out.append(n)
    return out


CONFIGS = {"base": []}
for fam in HELIUS_PURE + ["holderList", "devLaunch"]:
    CONFIGS["-" + fam] = fam_feats([fam])
CONFIGS["-liveTape(all)"] = fam_feats(["liveTapeFlow", "liveTapeBooks"])
CONFIGS["-tradeTapeInputs"] = fam_feats(["walletBook", "liveTapeBooks"])
CONFIGS["-allHelius"] = fam_feats(HELIUS_PURE)
CONFIGS["-allHelius+mixed"] = fam_feats(HELIUS_PURE + ["holderList", "devLaunch"])
CONFIGS["-tokensage(ref)"] = fam_feats(["tokensage"])
CONFIGS["-jupiter(ref)"] = fam_feats(["jupiter"])
HELIUS_FEATS = set(fam_feats(HELIUS_PURE))
CONFIGS["only:Helius"] = [f for f in MARKET if f not in HELIUS_FEATS]
for fam in ["liveTapeFlow", "curveTape", "snipers", "linked"]:
    keep = set(fam_feats([fam]))
    CONFIGS["only:" + fam] = [f for f in MARKET if f not in keep]
if TAG == "":
    CONFIGS["base(seeds4-6)"] = []

if len(sys.argv) > 6 and sys.argv[6] == "extra":
    CONFIGS = {
        "base": [],
        "-allHelius": fam_feats(HELIUS_PURE),
        "-flowFamilies(liveTape+curve)": fam_feats(["liveTapeFlow", "liveTapeBooks", "curveTape"]),
        "-holderFamilies(wallets+linked+snipers+book)": fam_feats(["wallets", "linked", "snipers", "walletBook"]),
        "-curve+liveTapeFlow": fam_feats(["liveTapeFlow", "curveTape"]),
    }
SEEDS = [s for g in SEED_SETS for s in g]
results = {"test_days": TEST_DAYS, "configs": {k: v for k, v in CONFIGS.items()}, "folds": {}}
preds_all = {k: [] for k in CONFIGS}
meta = []
t0 = time.time()
for d in TEST_DAYS:
    test = df[df["_day"] == d]
    train = df[(df["_at"] < pd.Timestamp(d, tz="UTC")) & (~df["_token"].isin(set(test["_token"])))]
    meta.append(dict(day=d, n_test=len(test), wins_test=int(test["_y"].sum()), n_train=len(train),
                     wins_train=int(train["_y"].sum())))
    for name, drop in CONFIGS.items():
        feats = [f for f in MARKET if f not in set(drop)]
        seeds = [4, 5, 6] if name == "base(seeds4-6)" else SEEDS
        p, trees = fit_predict(train, test, feats, seeds)
        preds_all[name].append(p)
        results["folds"].setdefault(d, {})[name] = {"trees": trees, "n_feats": len(feats)}
    print(d, meta[-1], f"{time.time() - t0:.0f}s", flush=True)

test_all = df[df["_day"].isin(TEST_DAYS)].sort_values("_at")
# Order predictions to match test_all (fold by fold, day order kept).
order = pd.concat([df[df["_day"] == d] for d in TEST_DAYS])
np.savez_compressed(
    f"{out_dir}/ablation_preds{TAG}.npz",
    y=order["_y"].to_numpy(), day=order["_day"].to_numpy(), lv=order["_lv"].to_numpy(),
    score=pd.to_numeric(order["_score"], errors="coerce").to_numpy(),
    seat_trees=pd.to_numeric(order["_seat_trees"], errors="coerce").to_numpy(),
    seat_linear=pd.to_numeric(order["_seat_linear"], errors="coerce").to_numpy(),
    seat_forest=pd.to_numeric(order["_seat_forest"], errors="coerce").to_numpy(),
    seat_blend=pd.to_numeric(order["_seat_blend"], errors="coerce").to_numpy(),
    **{"p__" + k: np.concatenate(v) for k, v in preds_all.items()},
)
results["meta"] = meta
json.dump(results, open(f"{out_dir}/ablation_run{TAG}.json", "w"), indent=1)
print("done", f"{time.time() - t0:.0f}s")
