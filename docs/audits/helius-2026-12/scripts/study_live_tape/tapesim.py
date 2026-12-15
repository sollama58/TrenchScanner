#!/usr/bin/env python3
"""Minute-step simulation of the live tape's page budget and the tape-logs feed, as the code runs them.

Code it follows (read-only worktree /home/user/ts-audit-ro at 2d0d3d1):
- liveTape.ts:127-160 shared bucket (P pages a minute, cap P; logs charged at 10 credits a page, floor -P);
  172-186 first-page reserve (R a minute, contenders with no page only); 338-420 readLiveTape: logs extend a page
  they covered since it was read (364-367), logs alone make a page after 15 min of cover or a page's worth of
  trades (369-375), missing pages before stale ones, both in queue order (384-388); re-read at >= refresh (380);
  livePageOf <= 15 min (431-434); shape and 5m flow need <= 5 min (591-612); pages dropped after 60 min (81, 109).
- tapeLogsFeed.ts:111-146 follow(): prune coins not asked for IDLE (251-257), enforce the ceiling P*10 credits a
  minute by letting the heaviest go and holding them 10 min (264-289), take new coins only while fewer than
  MAX_COINS are followed and the minute is not spent; a followed coin is kept while it is asked (sticky).
- scanJob.ts:2521-2535 queue order (contenders first, then churn); 2600-2614 queue = contenders and held alerts.
Calibration targets are the measured ones (outcomes export, meter, heartbeat): see calibrate output.
Assumptions (not in any saved data, so varied in the sensitivity runs): arrivals into the queue per decided coin
(A), dwell of coins never decided (m_nd), the wait from queue entry to the first decision (a0, pg), the share of
first pages read by the entry fast path half a cycle early (f_fp), per-coin logs cost (lognormal), the share of
followed coins the feed can vouch for (coverable), decisions on coins never queued (nonqueued).
"""
import json, math, sys
import numpy as np

PROF = json.load(open(__file__.rsplit("/", 1)[0] + "/profile.json"))["first_per_hour"]

DEFAULTS = dict(P=10, R=3, logs_max=10, idle=5, refresh=3, days=8, seed=1,
                A=3.0, m_post=22.0, m_nd=14.0, a0=0.55, pg=0.40, f_fp=0.30, coverable=0.7,
                logs_med=1.6, logs_sig=1.3, nonqueued=0.02, load=1.0, bg=0.0, burst_k=0.0,
                d_lo=2.0, d_hi=12.0, tau=0.0, nq_slope=0.0)


def simulate(**kw):
    p = dict(DEFAULTS); p.update(kw)
    rng = np.random.default_rng(p["seed"])
    P, R, LMAX, IDLE, REF = p["P"], p["R"], p["logs_max"], p["idle"], p["refresh"]
    T = int(p["days"] * 1440)
    warm = 1440  # first day discarded
    coins = []  # dicts
    active = []  # indices of coins in queue or followed
    pages = {}  # coin -> page time (minutes, float)
    tokens = float(P); rtokens = float(R)
    followed = {}  # coin -> dict(asked, since, cov_from)
    noisy = {}
    logs_pending = 0.0
    out = dict(dec_first=[], dec_later=[], hourly=[], pages=0, rpages=0, logs=0.0, fromlogs=0, minutes=0,
               dec_by_hour=[], queue_17=[], capped_17=[], logs_cov_17=[], fromlogs_17=[], pages_17=[],
               map_17=[], per_min_pages=[])
    decided_events = {}  # minute -> list of (coin, kind)
    for t in range(T):
        h = (t // 60) % 24
        # arrivals
        if t % 5 == 0:
            mult = rng.gamma(p["burst_k"], 1.0 / p["burst_k"]) if p["burst_k"] > 0 else 1.0
        lam_dec = PROF[h] / 60.0 * p["load"] * mult
        lam = p["A"] * lam_dec + p["bg"] * p["load"]
        for _ in range(rng.poisson(lam)):
            c = dict(arr=t, churn=rng.random(), cost=float(np.exp(np.log(p["logs_med"]) + p["logs_sig"] * rng.standard_normal())),
                     cov=rng.random() < p["coverable"], fp=False)
            if rng.random() < lam_dec / lam:
                if rng.random() < p["nonqueued"] + p["nq_slope"] * max(0.0, PROF[h] * p["load"] - 15.0):
                    if t >= warm: out["dec_first"].append(None)
                    continue
                w = 0 if rng.random() < p["a0"] else int(rng.geometric(p["pg"]))
                c["dwell"] = w + 1 + rng.exponential(p["m_post"])
                c["fp"] = rng.random() < p["f_fp"]
                k = 0
                while w + 60 * k < c["dwell"]:
                    decided_events.setdefault(t + w + 60 * k, []).append((len(coins), "first" if k == 0 else "later"))
                    k += 1
            else:
                c["dwell"] = 1 + rng.exponential(p["m_nd"])
            coins.append(c)
            active.append(len(coins) - 1)
        queue = [i for i in active if coins[i]["arr"] <= t < coins[i]["arr"] + coins[i]["dwell"]]
        if p["tau"] > 0:
            queue.sort(key=lambda i: -(coins[i]["churn"] - (t - coins[i]["arr"]) / p["tau"]))
        else:
            queue.sort(key=lambda i: -coins[i]["churn"])
        # logs feed follow(): prune idle, enforce ceiling on last minute's cost, take new coins
        for i in list(followed):
            if t - followed[i]["asked"] > IDLE:
                del followed[i]
        for i in list(noisy):
            if t - noisy[i] >= 10:
                del noisy[i]
        ceiling = P * 10.0
        last = {i: f["last"] for i, f in followed.items()}
        spent = sum(last.values())
        if spent > ceiling:
            for i in sorted(last, key=lambda i: -last[i]):
                if spent <= ceiling or last[i] == 0: break
                del followed[i]; noisy[i] = t; spent -= last[i]
        capped = 0
        for i in queue:
            if i in followed:
                followed[i]["asked"] = t
            elif LMAX > 0:
                if len(followed) >= LMAX:
                    capped += 1; continue
                if i in noisy: continue
                if spent >= ceiling: continue
                followed[i] = dict(asked=t, since=t, cov_from=(t + 1) if coins[i]["cov"] else None, last=0.0)
        # charge last minute's logs (chargeLogs)
        tokens = min(P, tokens + P)  # refill one minute
        tokens = max(-P, tokens - logs_pending / 10.0)
        rtokens = min(R, rtokens + R)
        # classify
        missing, stale, fromlogs = [], [], 0
        for i in queue:
            pg = pages.get(i)
            f = followed.get(i)
            cs = f["cov_from"] if f and f["cov_from"] is not None and f["cov_from"] <= t else None
            if cs is not None:
                if pg is not None and cs <= pg:
                    pages[i] = t; fromlogs += 1; continue
                if pg is None:
                    tradesish = coins[i]["cost"] * 15 * (t - cs)  # ~15 priced trades a credit of logs (inferred)
                    if t - cs >= 15 or tradesish >= 100:
                        pages[i] = t; fromlogs += 1; continue
            if pg is None or t - pg >= 60:
                if pg is not None: del pages[i]
                missing.append(i)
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
            pages[i] = t - (0.5 if (first and coins[i]["fp"]) else 0.0)
        # logs bytes this minute (billed; charged next cycle)
        lm = 0.0
        for i, f in followed.items():
            c = coins[i]["cost"] * float(np.exp(0.5 * rng.standard_normal() - 0.125))
            f["last"] = c; lm += c
        logs_pending = lm
        # decisions
        for i, kind in decided_events.pop(t, []):
            pg = pages.get(i)
            if pg is not None:
                age = (t - pg) * 60.0 + min(55.0, p["d_lo"] + rng.exponential(p["d_hi"]))
                rec = age if age <= 900 else None
            else:
                rec = None
            if t >= warm:
                out["dec_first" if kind == "first" else "dec_later"].append(rec)
                out["dec_by_hour"].append((t // 60, rec))
        # hourly training rows of queued coins (once an hour per coin, 30 min into each hour of its dwell)
        if t >= warm:
            for i in queue:
                if (t - coins[i]["arr"]) % 60 == 30:
                    pg = pages.get(i)
                    out["hourly"].append(None if pg is None else (t - pg) * 60.0 + min(55.0, p["d_lo"] + rng.exponential(p["d_hi"])))
            out["pages"] += len(due); out["rpages"] += rgot; out["logs"] += lm; out["fromlogs"] += fromlogs
            out["minutes"] += 1
            if h == 17:
                out["queue_17"].append(len(queue)); out["capped_17"].append(capped)
                out["logs_cov_17"].append(sum(1 for i, f in followed.items() if f["cov_from"] is not None and f["cov_from"] <= t))
                out["fromlogs_17"].append(fromlogs); out["pages_17"].append(len(due) + rgot)
                out["map_17"].append(sum(1 for i, pt in pages.items() if t - pt <= 60))
        # forget coins that left the queue and the feed and whose page is gone
        if t % 30 == 0:
            keep = []
            for i in active:
                c = coins[i]
                if t < c["arr"] + c["dwell"] or i in followed:
                    keep.append(i)
                elif i in pages and t - pages[i] <= 60:
                    keep.append(i)
                else:
                    pages.pop(i, None)
            active = keep
    return p, out


def summarize(p, out):
    def dist(xs):
        n = len(xs)
        ages = sorted(a for a in xs if a is not None)
        le = lambda s: sum(1 for a in xs if a is not None and a <= s) / n
        return dict(n=n, le60=le(60), le180=le(180), le300=le(300), le900=le(900), none=1 - le(900),
                    p50=(ages[len(ages) // 2] if ages else None), p90_all=None)
    allx = out["dec_first"] + out["dec_later"]
    s = dict(first=dist(out["dec_first"]), later=dist(out["dec_later"]), all=dist(allx), hourly=dist(out["hourly"]))
    # median / p90 over all decisions, counting no page as +inf
    vals = sorted((a if a is not None else float("inf")) for a in allx)
    s["all"]["p50"] = vals[len(vals) // 2]; s["all"]["p90_all"] = vals[int(0.9 * len(vals))]
    m = out["minutes"]
    s["pages_per_min"] = out["pages"] / m; s["reserve_per_min"] = out["rpages"] / m; s["logs_per_min"] = out["logs"] / m
    s["credits_per_day"] = (10 * (out["pages"] + out["rpages"]) + out["logs"]) / m * 1440
    s["fromlogs_per_min"] = out["fromlogs"] / m
    for k in ("queue_17", "capped_17", "logs_cov_17", "fromlogs_17", "pages_17", "map_17"):
        s[k] = float(np.mean(out[k])) if out[k] else None
    # by load: decisions per (day,hour) are not tracked; use the hour-of-day profile buckets
    byh = {}
    for hh, rec in out["dec_by_hour"]:
        byh.setdefault(hh, []).append(rec)
    lb = {}
    for hh, v in byh.items():
        n = len(v); b = 0 if n < 20 else 20 if n < 30 else 30 if n < 40 else 40 if n < 50 else 50
        lb.setdefault(b, []).extend(v)
    s["load_le180"] = {b: round(sum(1 for a in v if a is not None and a <= 180) / len(v), 3) for b, v in sorted(lb.items())}
    s["load_none"] = {b: round(sum(1 for a in v if a is None) / len(v), 3) for b, v in sorted(lb.items())}
    s["load_n"] = {b: len(v) for b, v in sorted(lb.items())}
    bins = [0, 15, 30, 60, 90, 120, 180, 240, 301, 901]
    xs = out["dec_first"]; n = len(xs)
    hist = {}
    for lo, hi in zip(bins[:-1], bins[1:]):
        hist[f"{lo}-{hi}"] = round(sum(1 for a in xs if a is not None and lo <= a < hi) / n, 3)
    hist["none"] = round(sum(1 for a in xs if a is None) / n, 3)
    s["first_hist"] = hist
    return s


if __name__ == "__main__":
    kw = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
    p, out = simulate(**kw)
    print(json.dumps(summarize(p, out), indent=1, default=float))
