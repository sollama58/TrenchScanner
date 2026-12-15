#!/usr/bin/env python3
"""Paired (common random numbers) version of tapesim.py: the coins, their arrivals, decision moments, logs cost
and timing offsets are drawn once per seed, so a baseline run and an extent run see the same coins and the
same moments; only the budget logic differs. See tapesim.py's docstring for the code each step follows.
Usage: python3 -I tapesim2.py '<json params>'  (prints a summary)"""
import json, math, sys
import numpy as np

PROF = json.load(open(__file__.rsplit("/", 1)[0] + "/profile.json"))["first_per_hour"]

DEFAULTS = dict(P=10, R=3, logs_max=10, idle=5, refresh=3, days=8, seed=1,
                A=3.0, m_post=22.0, m_nd=14.0, a0=0.68, pg=0.40, f_fp=0.25, coverable=0.7,
                logs_med=1.6, logs_sig=1.3, nonqueued=0.02, nq_slope=0.0, load=1.0, bg=0.4, burst_k=1.0,
                d_lo=2.0, d_hi=12.0, tau=120.0, warm_days=1)


def world(p):
    """Everything random, drawn up front."""
    rng = np.random.default_rng(p["seed"])
    T = int(p["days"] * 1440)
    coins, events = [], {}
    mult = 1.0
    for t in range(T):
        h = (t // 60) % 24
        if t % 5 == 0:
            mult = rng.gamma(p["burst_k"], 1.0 / p["burst_k"]) if p["burst_k"] > 0 else 1.0
        lam_dec = PROF[h] / 60.0 * p["load"] * mult
        lam = p["A"] * lam_dec + p["bg"] * p["load"]
        for _ in range(rng.poisson(lam)):
            c = dict(arr=t, churn=float(rng.random()),
                     cost=float(np.exp(np.log(p["logs_med"]) + p["logs_sig"] * rng.standard_normal())),
                     cov=bool(rng.random() < p["coverable"]), fp=False, noff=int(rng.integers(0, 100000)))
            if rng.random() < lam_dec / lam:
                if rng.random() < p["nonqueued"] + p["nq_slope"] * max(0.0, PROF[h] * p["load"] - 15.0):
                    events.setdefault(t, []).append((-1, "first", 0.0))
                    continue
                w = 0 if rng.random() < p["a0"] else int(rng.geometric(p["pg"]))
                c["dwell"] = w + 1 + float(rng.exponential(p["m_post"]))
                c["fp"] = bool(rng.random() < p["f_fp"])
                k = 0
                while w + 60 * k < c["dwell"]:
                    d = min(55.0, p["d_lo"] + float(rng.exponential(p["d_hi"])))
                    events.setdefault(t + w + 60 * k, []).append((len(coins), "first" if k == 0 else "later", d))
                    k += 1
            else:
                c["dwell"] = 1 + float(rng.exponential(p["m_nd"]))
            coins.append(c)
    noise = np.exp(0.5 * rng.standard_normal(100000 + T) - 0.125)
    hourly_d = np.minimum(55.0, p["d_lo"] + rng.exponential(p["d_hi"], size=T + 1))
    return coins, events, noise, hourly_d


def run(p, w):
    coins, events, noise, hourly_d = w
    P, R, LMAX, IDLE, REF = p["P"], p["R"], p["logs_max"], p["idle"], p["refresh"]
    T = int(p["days"] * 1440); warm = int(p["warm_days"] * 1440)
    by_arr = {}
    for i, c in enumerate(coins):
        by_arr.setdefault(c["arr"], []).append(i)
    active, pages, followed, noisy, src = [], {}, {}, {}, {}
    tokens, rtokens, logs_pending = float(P), float(R), 0.0
    dec, hourly = {}, {}
    acc = dict(pages=0, rpages=0, logs=0.0, minutes=0, logs_idle=0.0, logs_decided=0.0)
    for t in range(T):
        active.extend(by_arr.get(t, []))
        queue = [i for i in active if coins[i]["arr"] <= t < coins[i]["arr"] + coins[i]["dwell"]]
        queue.sort(key=lambda i: -(coins[i]["churn"] - (t - coins[i]["arr"]) / p["tau"]))
        for i in list(followed):
            if t - followed[i]["asked"] > IDLE: del followed[i]
        for i in list(noisy):
            if t - noisy[i] >= 10: del noisy[i]
        ceiling = P * 10.0
        spent = sum(f["last"] for f in followed.values())
        if spent > ceiling:
            for i in sorted(followed, key=lambda i: -followed[i]["last"]):
                if spent <= ceiling or followed[i]["last"] == 0: break
                spent -= followed[i]["last"]; del followed[i]; noisy[i] = t
        for i in queue:
            if i in followed:
                followed[i]["asked"] = t
            elif LMAX > 0 and len(followed) < LMAX and i not in noisy and spent < ceiling:
                followed[i] = dict(asked=t, cov_from=(t + 1) if coins[i]["cov"] else None, last=0.0)
        tokens = min(P, tokens + P)
        tokens = max(-P, tokens - logs_pending / 10.0)
        rtokens = min(R, rtokens + R)
        missing, stale = [], []
        for i in queue:
            pg = pages.get(i); f = followed.get(i)
            cs = f["cov_from"] if f and f["cov_from"] is not None and f["cov_from"] <= t else None
            if cs is not None:
                if pg is not None and cs <= pg:
                    pages[i] = t; src[i] = "logs"; continue
                if pg is None and (t - cs >= 15 or coins[i]["cost"] * 15 * (t - cs) >= 100):
                    pages[i] = t; src[i] = "logs"; continue
            if pg is None or t - pg >= 60:
                pages.pop(i, None); missing.append(i)
            elif t - pg >= REF:
                stale.append(i)
        queued = missing + stale
        got = max(0, min(len(queued), int(math.floor(tokens))))
        tokens -= got
        due = queued[:got]
        waiting = missing[len(due):] if len(due) < len(missing) else []
        rgot = max(0, min(len(waiting), int(math.floor(rtokens)))) if R > 0 else 0
        rtokens -= rgot
        for i in due + waiting[:rgot]:
            first = i not in pages
            pages[i] = t - (0.5 if (first and coins[i]["fp"]) else 0.0); src[i] = "helius"
        lm = 0.0; qset = set(queue); lm_idle = 0.0
        for i, f in followed.items():
            c = coins[i]["cost"] * noise[coins[i]["noff"] + t]
            f["last"] = c; lm += c
            if i not in qset: lm_idle += c
        logs_pending = lm
        for i, kind, d in events.get(t, []):
            if t < warm: continue
            pg = pages.get(i) if i >= 0 else None
            age = None
            if pg is not None:
                a = (t - pg) * 60.0 + d
                age = a if a <= 900 else None
            dec[(i, t)] = (kind, age, t, src.get(i) if age is not None else None)
        if t >= warm:
            for i in queue:
                if (t - coins[i]["arr"]) % 60 == 30:
                    pg = pages.get(i)
                    a = None if pg is None else (t - pg) * 60.0 + float(hourly_d[t])
                    hourly[(i, t)] = a if a is not None and a <= 900 else None
            acc["pages"] += len(due); acc["rpages"] += rgot; acc["logs"] += lm; acc["minutes"] += 1; acc["logs_idle"] += lm_idle
        if t % 30 == 0:
            keep = []
            for i in active:
                c = coins[i]
                if t < c["arr"] + c["dwell"] or i in followed or (i in pages and t - pages[i] <= 60):
                    keep.append(i)
                else:
                    pages.pop(i, None)
            active = keep
    return dec, hourly, acc


def cat(a):
    if a is None: return "none"
    if a <= 180: return "le3"
    if a <= 300: return "3to5"
    return "5to15"


def summary(dec, hourly, acc):
    def stats(vals):
        n = len(vals)
        if n == 0: return {}
        le = lambda s: sum(1 for a in vals if a is not None and a <= s) / n
        srt = sorted(a if a is not None else float("inf") for a in vals)
        return dict(n=n, le60=le(60), le180=le(180), le300=le(300), le900=le(900), none=1 - le(900),
                    p50=srt[n // 2], p90=srt[int(0.9 * n)])
    allv = [v[1] for v in dec.values()]
    first = [v[1] for v in dec.values() if v[0] == "first"]
    logs_share = sum(1 for v in dec.values() if v[3] == "logs") / max(1, len(dec))
    later = [v[1] for v in dec.values() if v[0] == "later"]
    m = acc["minutes"]
    return dict(logs_share=logs_share, all=stats(allv), first=stats(first), later=stats(later), hourly=stats(list(hourly.values())),
                pages_per_min=acc["pages"] / m, reserve_per_min=acc["rpages"] / m, logs_per_min=acc["logs"] / m,
                credits_per_day=(10 * (acc["pages"] + acc["rpages"]) + acc["logs"]) / m * 1440,
                page_credits_per_day=10 * acc["pages"] / m * 1440, logs_idle_share=acc["logs_idle"] / max(1e-9, acc["logs"]), reserve_credits_per_day=10 * acc["rpages"] / m * 1440,
                logs_credits_per_day=acc["logs"] / m * 1440)


def transitions(base, ext):
    """P(extent category | baseline category) over decisions, plus the mean extra age within <=5 min."""
    cats = ["le3", "3to5", "5to15", "none"]
    M = {a: {b: 0 for b in cats} for a in cats}
    extra = {a: [] for a in cats}
    for k, v0 in base.items():
        a0 = v0[1]
        if k not in ext: continue
        a1 = ext[k][1]
        M[cat(a0)][cat(a1)] += 1
        if a0 is not None and a1 is not None:
            extra[cat(a0)].append(a1 - a0)
    out = {}
    for a in cats:
        n = sum(M[a].values())
        out[a] = dict(n=n, **{b: (M[a][b] / n if n else 0.0) for b in cats},
                      mean_extra_s=(float(np.mean(extra[a])) if extra[a] else 0.0))
    return out


if __name__ == "__main__":
    kw = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
    p = dict(DEFAULTS); p.update(kw)
    d, h, a = run(p, world(p))
    print(json.dumps(summary(d, h, a), indent=1, default=float))
