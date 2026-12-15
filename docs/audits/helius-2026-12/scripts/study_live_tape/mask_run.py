#!/usr/bin/env python3
"""The live-tape cut on the model replica (findings/model_value: same rows, same walk-forward LightGBM with
production's settings, 12-06..12-15 test days). Instead of removing inputs, each scenario changes the live-tape
inputs row by row the way the cut would: a row's page state today (from shapeAgeSec / recentBuyersRead) moves to
the extent's state drawn from the simulator's transition matrix (transitions.json). Worse states only (a row
the cut would improve keeps today's values: conservative for the logs-off extents):
  none  -> every liveTapeFlow and liveTapeBooks learner input null (livePageOf returns nothing)
  5to15 -> liveTapeFlow inputs null (shape* and the 5m flow need a page <= 5 min), books kept
  <=5 min both ways -> shapeAgeSec shifted by a simulated extra age (other values kept: older readings can't be
           rebuilt from the export; a limitation)
"steady": training and test rows both carry the cut (after 21 days of it). "skew": test rows only (the first
weeks, models trained on today's coverage). Curve stress: the curve tape's 14 inputs nulled on a random half of the
rows that have them (train and test), the same half for the scenario and its own base.
Usage: venv/bin/python -I mask_run.py <out_dir> [scenario ...]"""
import json, sys, time
import numpy as np, pandas as pd, lightgbm as lgb
MV = "/tmp/claude-0/s/807032852421/scratchpad/audit/findings/model_value"
sys.path.insert(0, MV)
from families import FAMILIES  # noqa: E402
HERE = __file__.rsplit("/", 1)[0]
out_dir = sys.argv[1]
only = set(sys.argv[2:])
lists = json.load(open(MV + "/feature_lists.json"))
MARKET = list(lists["MARKET_LEARNER_FEATURE_NAMES"])
FLOW = [f for f in MARKET if f in FAMILIES["liveTapeFlow"]["features"]]
BOOKS = [f for f in MARKET if f in FAMILIES["liveTapeBooks"]["features"]]
CURVE = [f for f in MARKET if f in FAMILIES["curveTape"]["features"]]
TR = json.load(open(HERE + "/transitions.json"))
CATS = ["le3", "3to5", "5to15", "none"]

recs = []
for line in open(MV + "/event_rows.jsonl"):
    r = json.loads(line)
    if not r["keep"]: continue
    f = r["features"]
    rec = {k: f.get(k) for k in MARKET}
    a, rbr, flow = f.get("shapeAgeSec"), f.get("recentBuyersRead"), f.get("tradesPerMin5m")
    # shape* exist only from 2026-11-28; before, the 5m flow (also a page <= 5 min) marks a recent page.
    if a is not None: rec["_cat"] = "le3" if a <= 180 else "3to5"
    elif flow is not None: rec["_cat"] = "le3"
    else: rec["_cat"] = "5to15" if rbr is not None else "none"
    rec["_curve"] = f.get("curveCoveredSec") is not None
    rec["_token"] = r["tokenId"]; rec["_at"] = r["anchorAt"]; rec["_lv"] = r["labelValue"]
    recs.append(rec)
df = pd.DataFrame(recs)
df["_at"] = pd.to_datetime(df["_at"], utc=True)
df = df.sort_values("_at").reset_index(drop=True)
df["_day"] = df["_at"].dt.strftime("%Y-%m-%d")
df["_y"] = (df["_lv"] > 0).astype(int)
for k in MARKET: df[k] = pd.to_numeric(df[k], errors="coerce").astype(float)
TEST_DAYS = sorted(df["_day"].unique())[-10:]
print("rows", len(df), "today's states", df["_cat"].value_counts().to_dict(), "curve present", int(df["_curve"].sum()), flush=True)

PARAMS = dict(objective="binary", learning_rate=0.05, max_depth=3, num_leaves=8, min_data_in_leaf=30,
              min_sum_hessian_in_leaf=1.0, lambda_l2=1.0, bagging_fraction=0.8, bagging_freq=1,
              feature_fraction=0.8, max_bin=32, verbose=-1, num_threads=1, use_missing=True)
SEEDS = [1, 2, 3]


def weights(sub):
    newest = sub["_at"].max()
    age_d = (newest - sub["_at"]).dt.total_seconds() / 86400.0
    w = 0.5 ** (age_d / 14.0)
    run = np.where(sub["_y"] == 1, 1 + 0.5 * np.maximum(0, sub["_lv"] - 1), 1.0)
    return (w * run).to_numpy()


def fit_predict(train, test):
    train = train.sort_values("_at")
    cut = int(len(train) * 0.8)
    valid = train.iloc[cut:]; fit = train.iloc[:cut]
    fit = fit[~fit["_token"].isin(set(valid["_token"]))]
    wf, wv = weights(fit), weights(valid)
    preds = np.zeros(len(test))
    for s in SEEDS:
        p = dict(PARAMS, seed=s, bagging_seed=s, feature_fraction_seed=s, data_random_seed=s)
        dtr = lgb.Dataset(fit[MARKET], fit["_y"], weight=wf, free_raw_data=False)
        dva = lgb.Dataset(valid[MARKET], valid["_y"], weight=wv, reference=dtr)
        m = lgb.train(p, dtr, num_boost_round=300, valid_sets=[dva], callbacks=[lgb.early_stopping(30, verbose=False)])
        preds += m.predict(test[MARKET], num_iteration=m.best_iteration or None)
    return preds / len(SEEDS)


def apply_cut(d, cfg, ext, mask_rows, rng):
    """Moves each masked row's live-tape inputs to its drawn state (worse states only)."""
    T = TR[cfg][ext]
    cats = d["_cat"].to_numpy()
    new = cats.copy()
    for a in CATS:
        idx = np.where((cats == a) & mask_rows)[0]
        if len(idx) == 0: continue
        probs = np.array([T[a]["p"][b] for b in CATS]); probs = probs / probs.sum()
        new[idx] = rng.choice(CATS, size=len(idx), p=probs)
    rank = {c: i for i, c in enumerate(CATS)}
    worse = np.array([rank[n] > rank[o] for o, n in zip(cats, new)])
    to_none = worse & (new == "none")
    to_515 = worse & (new == "5to15")
    d.loc[to_none, FLOW + BOOKS] = np.nan
    d.loc[to_515, FLOW] = np.nan
    # still <= 5 min: shift the page's age (draw an extra age from the simulator's pairs)
    stay = mask_rows & np.isin(cats, ["le3", "3to5"]) & np.isin(new, ["le3", "3to5"])
    for a in ("le3", "3to5"):
        idx = np.where(stay & (cats == a))[0]
        if len(idx) == 0: continue
        extra = rng.choice(np.array(T[a]["extra"]), size=len(idx))
        cur = d["shapeAgeSec"].to_numpy()[idx]
        hi = np.where(new[idx] == "le3", 180.0, 300.0); lo = np.where(new[idx] == "le3", 0.0, 181.0)
        d.loc[d.index[idx], "shapeAgeSec"] = np.clip(cur + np.maximum(extra, 0.0), lo, hi)
    return dict(to_none=int(to_none.sum()), to_515=int(to_515.sum()), moved=int(worse.sum()), rows=int(mask_rows.sum()))


def curve_stress(d, rng):
    idx = np.where(d["_curve"].to_numpy() & (rng.random(len(d)) < 0.5))[0]
    d.loc[d.index[idx], CURVE] = np.nan
    return len(idx)


SCEN = {
    "base": dict(),
    "P8": dict(cfg="C1", ext="P8"), "P6": dict(cfg="C1", ext="P6"), "P4": dict(cfg="C1", ext="P4"),
    "P4_C4": dict(cfg="C4", ext="P4"),
    "P6_skew": dict(cfg="C1", ext="P6", skew=True), "P4_skew": dict(cfg="C1", ext="P4", skew=True),
    "P8_logs5": dict(cfg="C1", ext="P8_logs5"), "P6_logs0": dict(cfg="C1", ext="P6_logs0"),
    "P4_logs0": dict(cfg="C1", ext="P4_logs0"),
    "cs_base": dict(curve=True), "cs_P6": dict(cfg="C1", ext="P6", curve=True), "cs_P4": dict(cfg="C1", ext="P4", curve=True),
    "cs_noLiveTape": dict(curve=True, all_none=True),
    "noLiveTape": dict(all_none=True, one_draw=True),
    "noLiveTape_noCurve": dict(all_none=True, no_curve=True, one_draw=True),
}
DRAWS = [11, 12, 13]
order = pd.concat([df[df["_day"] == d] for d in TEST_DAYS])
meta = {"test_days": TEST_DAYS, "y": order["_y"].tolist(), "day": order["_day"].tolist(),
        "cat": order["_cat"].tolist(), "curve": order["_curve"].astype(int).tolist()}
json.dump(meta, open(f"{out_dir}/mask_meta.json", "w"))
t0 = time.time()
for name, sc in SCEN.items():
    if only and name not in only: continue
    draws = [0] if name == "base" or sc.get("one_draw") else DRAWS
    for dr in draws:
        rng = np.random.default_rng(dr)
        d = df.copy()
        info = {}
        if sc.get("curve"):
            info["curve_masked"] = curve_stress(d, np.random.default_rng(1000 + dr))
        if sc.get("no_curve"):
            d.loc[:, CURVE] = np.nan
        if sc.get("all_none"):
            d.loc[:, FLOW + BOOKS] = np.nan
        elif "ext" in sc:
            mask_rows = d["_day"].isin(TEST_DAYS).to_numpy() if sc.get("skew") else np.ones(len(d), bool)
            info.update(apply_cut(d, sc["cfg"], sc["ext"], mask_rows, rng))
        preds = []
        for day in TEST_DAYS:
            test = d[d["_day"] == day]
            train = d[(d["_at"] < pd.Timestamp(day, tz="UTC")) & (~d["_token"].isin(set(test["_token"])))]
            preds.append(fit_predict(train, test))
        np.save(f"{out_dir}/pred_{name}_{dr}.npy", np.concatenate(preds))
        print(name, dr, info, f"{time.time() - t0:.0f}s", flush=True)
