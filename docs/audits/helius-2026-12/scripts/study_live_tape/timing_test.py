import time, numpy as np, lightgbm as lgb
rng = np.random.default_rng(0)
X = rng.standard_normal((11000, 169)); X[rng.random(X.shape) < 0.2] = np.nan
y = (rng.random(11000) < 0.15).astype(int)
for nt in (1, 2, 4):
    p = dict(objective="binary", learning_rate=0.05, max_depth=3, num_leaves=8, min_data_in_leaf=30, lambda_l2=1.0,
             bagging_fraction=0.8, bagging_freq=1, feature_fraction=0.8, max_bin=32, verbose=-1, num_threads=nt)
    t = time.time()
    d = lgb.Dataset(X[:9000], y[:9000]); v = lgb.Dataset(X[9000:], y[9000:], reference=d)
    m = lgb.train(p, d, num_boost_round=300, valid_sets=[v], callbacks=[lgb.early_stopping(30, verbose=False)])
    print(nt, "threads", round(time.time() - t, 2), "s", m.best_iteration)
