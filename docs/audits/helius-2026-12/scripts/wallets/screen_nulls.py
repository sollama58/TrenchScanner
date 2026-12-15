"""Share of screened rows whose wallet figures are null, in the saved screen samples (aggregate only)."""
import json, math, sys

def wilson(k, n, z=1.96):
    if n == 0:
        return (float("nan"),) * 2
    p = k / n
    d = 1 + z * z / n
    c = p + z * z / (2 * n)
    r = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return ((c - r) / d, (c + r) / d)

def rows_of(o):
    out = []
    def walk(x):
        if isinstance(x, dict):
            if "emptyTop10WalletPct" in x and "passed" in x:
                out.append(x)
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
    walk(o)
    return out

for path in sys.argv[1:]:
    rows = rows_of(json.load(open(path)))
    n = len(rows)
    print(path.split("/")[-1], "rows", n)
    for key in ("emptyTop10WalletPct", "freshTop10WalletPct", "sniperTop10WalletPct"):
        k = sum(1 for r in rows if r.get(key) is None)
        lo, hi = wilson(k, n)
        print(f"  {key} null {k}/{n} = {k/n:.1%} [{lo:.1%}-{hi:.1%}]" if n else "  none")
    # by passed
    for passed in (True, False):
        sub = [r for r in rows if r.get("passed") is passed]
        k = sum(1 for r in sub if r.get("emptyTop10WalletPct") is None)
        if sub:
            lo, hi = wilson(k, len(sub))
            print(f"  passed={passed}: empty null {k}/{len(sub)} = {k/len(sub):.1%} [{lo:.1%}-{hi:.1%}]")
