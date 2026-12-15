"""Tables for the streams/polling/api audit from the saved meter reads (aggregates only)."""
import json, sys, collections
RAW = "/tmp/claude-0/s/807032852421/scratchpad/audit/raw/"
day = json.load(open(RAW + "helius_20261215T172525Z.json"))
hour = json.load(open(RAW + "helius_hour_20261215T175324Z.json"))
DAYS = ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-13", "2026-12-14"]
ALLD = ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"]

def rows(d):
    for r in d["rows"]:
        yield dict(zip(d["columns"], r)) if len(d["columns"]) == len(r) else dict(zip(["t","process","feature","method","calls","requests","errors","rateLimited","credits"], r))

agg = collections.defaultdict(lambda: collections.defaultdict(lambda: [0, 0, 0]))
for r in rows(day):
    t = r["t"][:10]
    k = (r["process"], r["feature"], r["method"])
    a = agg[k][t]
    a[0] += r["calls"]; a[1] += r["requests"]; a[2] += r["credits"]

def sel(pred):
    return {k: v for k, v in agg.items() if pred(k)}

def table(title, pred, show_calls=False):
    print(f"\n## {title}\n")
    hdr = "| process | feature | method | " + " | ".join(d[5:] for d in ALLD) + " | mean6 (excl 12-12) |" + (" calls 12-14 | bytes/msg 12-14 |" if show_calls else "")
    print(hdr)
    print("|" + "---|" * (3 + len(ALLD) + 1 + (2 if show_calls else 0)))
    items = sorted(sel(pred).items(), key=lambda kv: -kv[1].get("2026-12-14", [0, 0, 0])[2])
    for k, v in items:
        vals = [v.get(d, [0, 0, 0])[2] for d in ALLD]
        mean6 = sum(v.get(d, [0, 0, 0])[2] for d in DAYS) / 6
        line = f"| {k[0]} | {k[1]} | {k[2]} | " + " | ".join(f"{x:,}" for x in vals) + f" | {mean6:,.0f} |"
        if show_calls:
            c = v.get("2026-12-14", [0, 0, 0])
            bpm = (c[2] / 2 * 100_000 / c[0]) if c[0] else 0
            line += f" {c[0]:,} | {bpm:,.0f} |"
        print(line)

mode = sys.argv[1] if len(sys.argv) > 1 else "all"
if mode in ("all", "ws"):
    table("Websocket rows (credits per day; calls = messages)", lambda k: k[2] == "websocket", show_calls=True)
if mode in ("all", "unlabelled"):
    table("worker-scanner unlabelled", lambda k: k[0] == "worker-scanner" and k[1] == "worker-scanner")
if mode in ("all", "api"):
    table("api process, every feature and method", lambda k: k[0] == "api")
if mode in ("all", "market"):
    table("marketRefresh and related gMA", lambda k: "marketRefresh" in k[1] or k[1] in ("live-price", "candidate-watch", "fast-match", "scan/viewedRefresh", "launch-screen", "trade-canary", "scan/launch-metadata", "candle-chain-fill", "scan/mayhem", "scan/pumpLaunch", "entry-fast-path/pumpLaunch"))
if mode in ("all", "apitotal"):
    print("\n## api totals per day\n")
    for d in ALLD:
        print(d, sum(v.get(d, [0, 0, 0])[2] for k, v in agg.items() if k[0] == "api"))
