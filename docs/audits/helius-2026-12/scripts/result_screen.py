"""Screen rejections per rule, before (12-08..12-14 without 12-12) vs after (12-16..12-22): share of screened coins whose
first screen failed on each rule (a coin can fail several). Aggregates only. Usage: screen7.py <screen.jsonl.gz>"""
import gzip, json, re, sys
from collections import Counter
B = {f"2026-12-{d:02d}" for d in (8, 9, 10, 11, 13, 14)}; A = {f"2026-12-{d:02d}" for d in range(16, 23)}
cnt = {"before": Counter(), "after": Counter()}; n = Counter(); failed = Counter()
norm = lambda s: re.sub(r"\d+(\.\d+)?", "N", s)
for line in gzip.open(sys.argv[1], "rt"):
    r = json.loads(line); day = (r.get("firstSeenAt") or "")[:10]
    side = "before" if day in B else "after" if day in A else None
    if not side or not r.get("ticks"): continue
    t = r["ticks"][0]; n[side] += 1
    if t[3] is False:
        failed[side] += 1
        for reason in set(norm(x) for x in (t[5] or [])): cnt[side][reason] += 1
print(f"screened coins: before {n['before']} ({n['before']/6:.0f}/day), after {n['after']} ({n['after']/7:.0f}/day)")
print(f"failed first screen: before {failed['before']/n['before']:.1%}, after {failed['after']/n['after']:.1%}")
for k in sorted(set(cnt["before"]) | set(cnt["after"]), key=lambda k: -cnt["after"][k] - cnt["before"][k])[:14]:
    print(f"  {k[:78]:78} {cnt['before'][k]/n['before']:6.1%} -> {cnt['after'][k]/n['after']:6.1%}")
