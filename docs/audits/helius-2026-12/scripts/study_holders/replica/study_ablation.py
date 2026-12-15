#!/usr/bin/env python3
"""Masked-input variants of the model replica (findings/model_value/ablation.py, same rows, folds, GBDT
settings, 9-seed bag). Instead of dropping a family, each variant blanks (NaN) chosen inputs on chosen
rows, to mimic what a Helius cut would leave missing:
  - train-only masks: the training-row skew a cut adds (production trains on event + hourly rows, and
    hourly rows wait for the wallet checks only 5 minutes, scanJob.ts:700; decisions wait however long it
    takes, scanJob.ts:880-883, so served decision rows keep the input);
  - masks follow a fixed per-row random number, so a 45% mask contains the 30% one (nested, paired);
  - 'tail' masks follow the wallet stage's order (scanJob.ts:2505-2514): rows of coins with no user-filter
    match and no model alert in the 6 h before the decision and no model alert in 3 days, the coins a
    shared-budget cut reaches first.
Usage: python -I study_ablation.py <event_rows.jsonl> <feature_lists.json> <out_dir> <seeds>
"""
import bisect, gzip, hashlib, json, sys, time, datetime as dt
import lightgbm as lgb
import numpy as np
import pandas as pd
MV = "/tmp/claude-0/s/807032852421/scratchpad/audit/findings/model_value"
sys.path.insert(0, MV)
from families import family_of  # noqa: E402
EXP = "/tmp/claude-0/s/807032852421/scratchpad/audit/exports/"
rows_path, lists_path, out_dir = sys.argv[1:4]
SEEDS = [int(x) for x in (sys.argv[4] if len(sys.argv) > 4 else "1,2,3,4,5,6,7,8,9").split(",")]
MARKET = list(json.load(open(lists_path))["MARKET_LEARNER_FEATURE_NAMES"])
recs = []
for line in open(rows_path):
    r = json.loads(line)
    if not r["keep"]:
        continue
    f = r["features"]
    rec = {k: f.get(k) for k in MARKET}
    rec.update(_id=r["id"], _token=r["tokenId"], _at=r["anchorAt"], _lv=r["labelValue"], _age=f.get("ageMinutes"))
    recs.append(rec)
df = pd.DataFrame(recs)
df["_at"] = pd.to_datetime(df["_at"], utc=True)
df = df.sort_values("_at").reset_index(drop=True)
df["_day"] = df["_at"].dt.strftime("%Y-%m-%d")
df["_y"] = (df["_lv"] > 0).astype(int)
for k in MARKET:
    df[k] = pd.to_numeric(df[k], errors="coerce").astype(float)
df = df.copy()
df["_u"] = [int(hashlib.sha1(i.encode()).hexdigest()[:8], 16) / 0xFFFFFFFF for i in df["_id"]]
# Tier of each decision row: recent (match or model alert in the 6 h before), called (model alert in 3 d), else tail.
def ts(s): return dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
matches, alerts = {}, {}
for line in gzip.open(EXP + "outcomes_21d.jsonl.gz", "rt"):
    r = json.loads(line)
    if r["sampleKind"] == "match": matches.setdefault(r["tokenId"], []).append(ts(r["anchorAt"]))
for line in gzip.open(EXP + "alerts_21d.jsonl.gz", "rt"):
    a = json.loads(line); alerts.setdefault(a["tokenId"], []).append(ts(a["createdAt"]))
for d in (matches, alerts):
    for k in d: d[k].sort()
def any_in(lst, lo, hi):
    i = bisect.bisect_left(lst, lo); return i < len(lst) and lst[i] < hi
def tier(tok, t):
    if any_in(matches.get(tok, []), t - 6 * 3600, t - 5) or any_in(alerts.get(tok, []), t - 6 * 3600, t - 5): return "recent"
    if any_in(alerts.get(tok, []), t - 3 * 86400, t - 5): return "called"
    return "tail"
df["_tier"] = [tier(tok, t.timestamp()) for tok, t in zip(df["_token"], df["_at"])]
print("rows", len(df), "tiers", df["_tier"].value_counts().to_dict(), flush=True)
TEST_DAYS = sorted(df["_day"].unique())[-10:]
PARAMS = dict(objective="binary", learning_rate=0.05, max_depth=3, num_leaves=8, min_data_in_leaf=30,
              min_sum_hessian_in_leaf=1.0, lambda_l2=1.0, bagging_fraction=0.8, bagging_freq=1,
              feature_fraction=0.8, max_bin=32, verbose=-1, num_threads=1, use_missing=True)
def weights(sub):
    newest = sub["_at"].max()
    age_d = (newest - sub["_at"]).dt.total_seconds() / 86400.0
    run = np.where(sub["_y"] == 1, 1 + 0.5 * np.maximum(0, sub["_lv"] - 1), 1.0)
    return (0.5 ** (age_d / 14.0) * run).to_numpy()
def fit_predict(train, test):
    train = train.sort_values("_at"); cut = int(len(train) * 0.8)
    valid = train.iloc[cut:]; fit = train.iloc[:cut]; fit = fit[~fit["_token"].isin(set(valid["_token"]))]
    wf, wv = weights(fit), weights(valid); preds = np.zeros(len(test))
    for s in SEEDS:
        p = dict(PARAMS, seed=s, bagging_seed=s, feature_fraction_seed=s, data_random_seed=s)
        dtr = lgb.Dataset(fit[MARKET], fit["_y"], weight=wf, free_raw_data=False)
        dva = lgb.Dataset(valid[MARKET], valid["_y"], weight=wv, reference=dtr)
        m = lgb.train(p, dtr, num_boost_round=300, valid_sets=[dva], callbacks=[lgb.early_stopping(30, verbose=False)])
        preds += m.predict(test[MARKET], num_iteration=m.best_iteration or None)
    return preds / len(SEEDS)
fam = lambda name: [n for n in MARKET if family_of(n) == name]
EMPTY = ["emptyTop10WalletPct"]
LINKED = fam("linked"); SNIPERS = fam("snipers")
print("linked inputs", len(LINKED), "sniper inputs", len(SNIPERS), flush=True)
# name -> (features, train row selector, test row selector); selectors take the frame, return a bool mask.
none = lambda d: np.zeros(len(d), bool)
share = lambda p: (lambda d: d["_u"].to_numpy() < p)
tail = lambda d: (d["_tier"] == "tail").to_numpy()
tail_called = lambda d: d["_tier"].isin(["tail", "called"]).to_numpy()
young_share = lambda p: (lambda d: ((d["_age"].astype(float) < 10) & (d["_u"] < p)).to_numpy())
CONFIGS = {
    "base": ([], none, none),
    "E train 30%": (EMPTY, share(0.30), none),
    "E train 45%": (EMPTY, share(0.45), none),
    "E train 60%": (EMPTY, share(0.60), none),
    "E train 75%": (EMPTY, share(0.75), none),
    "E train tail rows": (EMPTY, tail, none),
    "E train tail+called rows": (EMPTY, tail_called, none),
    "L train 15%": (LINKED, share(0.15), none),
    "L train 40%": (LINKED, share(0.40), none),
    "S train 15%": (SNIPERS, share(0.15), none),
    "S train 40%": (SNIPERS, share(0.40), none),
    "S young 10% train+test": (SNIPERS, young_share(0.10), young_share(0.10)),
    "E45+L40+S40 train": (EMPTY + LINKED + SNIPERS, share(0.45), none),
}
preds_all = {k: [] for k in CONFIGS}; t0 = time.time()
for d in TEST_DAYS:
    test = df[df["_day"] == d]
    train = df[(df["_at"] < pd.Timestamp(d, tz="UTC")) & (~df["_token"].isin(set(test["_token"])))]
    for name, (feats, trsel, tesel) in CONFIGS.items():
        tr, te = train.copy(), test.copy()
        if feats:
            m = trsel(tr)
            tr.loc[m, feats] = np.nan
            m2 = tesel(te)
            te.loc[m2, feats] = np.nan
        preds_all[name].append(fit_predict(tr, te))
    print(d, len(test), f"{time.time() - t0:.0f}s", flush=True)
order = pd.concat([df[df["_day"] == d] for d in TEST_DAYS])
nan = np.full(len(order), np.nan)
np.savez_compressed(f"{out_dir}/study_preds.npz", y=order["_y"].to_numpy(), day=order["_day"].to_numpy(),
                    lv=order["_lv"].to_numpy(), score=nan, seat_trees=nan, seat_linear=nan, seat_forest=nan, seat_blend=nan,
                    **{"p__" + k: np.concatenate(v) for k, v in preds_all.items()})
# Share of masked training rows per config on the last fold (what the mask did)
last = df[df["_at"] < pd.Timestamp(TEST_DAYS[-1], tz="UTC")]
print("masked share of the last fold's training rows:", {k: round(float(v[1](last).mean()), 3) for k, v in CONFIGS.items()})
print("done", f"{time.time() - t0:.0f}s")
