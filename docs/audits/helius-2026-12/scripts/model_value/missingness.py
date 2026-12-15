#!/usr/bin/env python3
"""Missing rates per Helius family per day, and whether missingness predicts the label.

Reads prep_rows.mts output. "Absent" = every one of the family's MARKET learner inputs is null or
missing on the row as stored (rawFeatures, before the trainer's masks). Days: all finalized
event rows (kept or not); the label test uses the kept (training) rows only.
Usage: python -I missingness.py <event_rows.jsonl> <feature_lists.json>
Prints markdown. Aggregates only.
"""
import json
import math
import sys
from collections import defaultdict

sys.path.insert(0, __file__.rsplit("/", 1)[0])
from families import FAMILIES, family_of  # noqa: E402

rows_path, lists_path = sys.argv[1:3]
lists = json.load(open(lists_path))
MARKET = list(lists["MARKET_LEARNER_FEATURE_NAMES"])
FAMS = ["wallets", "linked", "snipers", "walletBook", "liveTapeFlow", "liveTapeBooks", "curveTape", "holderList", "devLaunch"]
fam_inputs = {f: [n for n in MARKET if family_of(n) == f] for f in FAMS}

OUT_S, OUT_E = "2026-12-12T04:30:22Z", "2026-12-12T15:19:14Z"


def wilson(k, n, z=1.96):
    if n == 0:
        return (float("nan"), float("nan"))
    p = k / n
    den = 1 + z * z / n
    c = (p + z * z / (2 * n)) / den
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return (c - h, c + h)


def auc(scores, ys):
    pairs = sorted(zip(scores, ys))
    # rank-based AUC with ties averaged
    n1 = sum(ys)
    n0 = len(ys) - n1
    if n1 == 0 or n0 == 0:
        return float("nan")
    ranks = {}
    i = 0
    s_sorted = [p[0] for p in pairs]
    r = [0.0] * len(pairs)
    while i < len(pairs):
        j = i
        while j + 1 < len(pairs) and s_sorted[j + 1] == s_sorted[i]:
            j += 1
        for k in range(i, j + 1):
            r[k] = (i + j) / 2 + 1
        i = j + 1
    rsum = sum(r[k] for k in range(len(pairs)) if pairs[k][1] == 1)
    return (rsum - n1 * (n1 + 1) / 2) / (n1 * n0)


by_day = defaultdict(lambda: defaultdict(int))
n_day = defaultdict(int)
outage = defaultdict(int)
n_out = 0
lab = {f: {"abs": [0, 0], "pres": [0, 0]} for f in FAMS}  # [wins, n]
lab_age = {f: defaultdict(lambda: {"abs": [0, 0], "pres": [0, 0]}) for f in FAMS}
age_bucket = lambda a: "<5m" if a is not None and a < 5 else ("5-30m" if a is not None and a < 30 else ">=30m")
ind = {f: ([], []) for f in FAMS}
with open(rows_path) as fh:
    for line in fh:
        r = json.loads(line)
        if r["reason"] == "not-finalized":
            continue
        f = r["rawFeatures"]
        day = r["anchorAt"][:10]
        n_day[day] += 1
        in_out = OUT_S <= r["anchorAt"] <= OUT_E
        n_out += in_out
        for fam in FAMS:
            absent = all(f.get(k) is None for k in fam_inputs[fam])
            by_day[day][fam] += absent
            if in_out:
                outage[fam] += absent
            if r["keep"]:
                y = 1 if (r.get("labelValue") or 0) > 0 else 0
                key = "abs" if absent else "pres"
                lab[fam][key][0] += y
                lab[fam][key][1] += 1
                a = r["features"].get("ageMinutes") if r.get("features") else None
                lab_age[fam][age_bucket(a)][key][0] += y
                lab_age[fam][age_bucket(a)][key][1] += 1
                ind[fam][0].append(1 if absent else 0)
                ind[fam][1].append(y)

print("## Share of finalized event rows with the whole family absent, by UTC day (%)\n")
print("| Day | rows | " + " | ".join(FAMS) + " |")
print("|---|---:|" + "---:|" * len(FAMS))
for day in sorted(n_day):
    print(f"| {day} | {n_day[day]} | " + " | ".join(f"{100 * by_day[day][f] / n_day[day]:.1f}" for f in FAMS) + " |")
print(f"| 12-12 04:30-15:19 credits-out | {n_out} | " + " | ".join(
    f"{100 * outage[f] / n_out:.1f}" if n_out else "" for f in FAMS) + " |")

print("\n## Does a missing family predict the label? (kept training rows, all days)\n")
print("| Family | inputs | absent rows | 2x rate absent [95%] | 2x rate present [95%] | AUC of 'absent' alone |")
print("|---|---:|---:|---|---|---:|")
for fam in FAMS:
    wa, na = lab[fam]["abs"]
    wp, npres = lab[fam]["pres"]
    la, ha = wilson(wa, na)
    lp, hp = wilson(wp, npres)
    ra = f"{100 * wa / na:.1f}% [{100 * la:.1f}-{100 * ha:.1f}] (n={na})" if na else "n/a"
    rp = f"{100 * wp / npres:.1f}% [{100 * lp:.1f}-{100 * hp:.1f}] (n={npres})" if npres else "n/a"
    print(f"| {fam} | {len(fam_inputs[fam])} | {na} | {ra} | {rp} | {auc(*ind[fam]):.3f} |")

print("\n## The same, within coin-age buckets (age at decision), absent vs present 2x rate\n")
print("| Family | age | absent 2x [95%] (n) | present 2x [95%] (n) |")
print("|---|---|---|---|")
for fam in FAMS:
    for b in ("<5m", "5-30m", ">=30m"):
        wa, na = lab_age[fam][b]["abs"]
        wp, npres = lab_age[fam][b]["pres"]
        if na < 30:
            continue
        la, ha = wilson(wa, na)
        lp, hp = wilson(wp, npres)
        print(f"| {fam} | {b} | {100 * wa / na:.1f}% [{100 * la:.1f}-{100 * ha:.1f}] ({na}) | "
              f"{100 * wp / max(npres, 1):.1f}% [{100 * lp:.1f}-{100 * hp:.1f}] ({npres}) |")
