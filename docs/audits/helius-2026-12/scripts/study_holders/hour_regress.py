"""Hour-by-hour (12-15 03:00-17:59 UTC) meter calls against decisions an hour (event rows in the export), to split
demand-driven (contender) reads from the per-cycle budgets: calls = a + b * decisions. 15 points, so the
intercept and slope carry wide intervals (OLS, normal 95%). Aggregates only. *Inferred* split, not a meter split."""
import gzip, json, collections, math
import numpy as np
RAW = "/tmp/claude-0/s/807032852421/scratchpad/audit/raw/"; EXP = "/tmp/claude-0/s/807032852421/scratchpad/audit/exports/"
hour = json.load(open(RAW + "helius_hour_20261215T175324Z.json"))
H = {c: i for i, c in enumerate(hour["columns"])}
calls = collections.defaultdict(collections.Counter)
for r in hour["rows"]:
    h = r[H["t"]][:13]
    calls[h][(r[H["feature"]], r[H["method"]])] += r[H["calls"]]
ev = collections.Counter(); mt = collections.Counter()
for line in gzip.open(EXP + "outcomes_21d.jsonl.gz", "rt"):
    r = json.loads(line)
    if r["sampleKind"] == "event": ev[r["anchorAt"][:13]] += 1
    if r["sampleKind"] == "match": mt[r["anchorAt"][:13]] += 1
hours = [h for h in sorted(calls) if h >= "2026-12-15T03" and h <= "2026-12-15T16"]  # 17 is partial in the export (to 17:38) and meter (to 17:53)
x = np.array([ev[h] for h in hours], float)
print("hours", hours[0], "..", hours[-1], "n", len(hours), "decisions/h mean", x.mean().round(1), "matches/h mean", np.mean([mt[h] for h in hours]).round(1))
series = {
  "scan/wallets TABO calls": [("scan/wallets", "getTokenAccountsByOwnerV2")],
  "scan/snipers gTFA calls": [("scan/snipers", "getTransactionsForAddress")],
  "scan/snipers gMA calls": [("scan/snipers", "getMultipleAccounts")],
  "entry-fast-path/snipers gTFA calls": [("entry-fast-path/snipers", "getTransactionsForAddress")],
  "scan/linkedWallets sigs": [("scan/linkedWallets", "getSignaturesForAddress")],
  "scan/linkedWallets getTransaction": [("scan/linkedWallets", "getTransaction")],
  "scan/linkedWallets gPA V2": [("scan/linkedWallets", "getProgramAccountsV2")],
  "scan/linkedWallets gTFA calls": [("scan/linkedWallets", "getTransactionsForAddress")],
}
print("| series | mean/h | intercept a [95%] | per decision b [95%] | R^2 |\n|---|---:|---|---|---:|")
for name, keys in series.items():
    y = np.array([sum(calls[h][k] for k in keys) for h in hours], float)
    X = np.c_[np.ones_like(x), x]
    beta, res, *_ = np.linalg.lstsq(X, y, rcond=None)
    yhat = X @ beta; s2 = ((y - yhat) ** 2).sum() / (len(y) - 2)
    cov = s2 * np.linalg.inv(X.T @ X); se = np.sqrt(np.diag(cov))
    r2 = 1 - ((y - yhat) ** 2).sum() / ((y - y.mean()) ** 2).sum()
    print(f"| {name} | {y.mean():,.0f} | {beta[0]:,.0f} [{beta[0]-1.96*se[0]:,.0f}, {beta[0]+1.96*se[0]:,.0f}] | {beta[1]:.2f} [{beta[1]-1.96*se[1]:.2f}, {beta[1]+1.96*se[1]:.2f}] | {r2:.2f} |")
