"""Credit arithmetic for the display/misc menus, from the day-grain meter (aggregates only).
$ a month = credits a day x 30.4 x $5 / 1M."""
import json, collections
RAW = "/tmp/claude-0/s/807032852421/scratchpad/audit/raw/"
day = json.load(open(RAW + "helius_20261215T172525Z.json"))
COLS = day["columns"]
D6 = ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-13", "2026-12-14"]
agg = collections.defaultdict(lambda: collections.defaultdict(int))
for r in day["rows"]:
    r = dict(zip(COLS, r))
    agg[(r["process"], r["feature"], r["method"])][r["t"][:10]] += r["credits"]
def series(pred):
    out = collections.Counter()
    for k, v in agg.items():
        if pred(k):
            for d, c in v.items(): out[d] += c
    return out
usd = lambda c: c * 30.4 * 5 / 1e6
def show(name, s):
    m6 = sum(s[d] for d in D6) / 6
    print(f"{name}: 12-14 {s['2026-12-14']:,}  mean6 {m6:,.0f}  (${usd(m6):.2f}/mo mean)  days {[s[d] for d in D6]}")
    return m6

print("== api live trades")
sock = series(lambda k: k[1] == "stream/live-trades")
lt_gma = series(lambda k: k[1] == "live-trades")
lt_route = series(lambda k: k[0] == "api" and k[1].endswith("/trades/live"))
lt_route_ext = series(lambda k: k[1] == "api /ext/v1/site/api /tokens/:mintAddress/trades/live")
lt_route_web = series(lambda k: k[1] == "api /tokens/:mintAddress/trades/live")
show("socket", sock); show("live-trades gMA", lt_gma); show("route gMA (all)", lt_route)
show("route gMA ext (new follows started by the extension map)", lt_route_ext)
show("route gMA web token view", lt_route_web)
allLT = collections.Counter(); [allLT.update(x) for x in (sock, lt_gma, lt_route)]
show("live trades total", allLT)
for cap in (20_000, 15_000, 10_000, 5_000):
    saved = sum(max(0, sock[d] - cap) for d in D6) / 6
    days_hit = sum(1 for d in D6 if sock[d] > cap)
    print(f"  socket day budget {cap:,}: saves {saved:,.0f}/day mean6 (${usd(saved):.2f}/mo), binds on {days_hit}/6 days")

print("== api live curves group")
for name, pred in [
    ("socket stream/live-curve", lambda k: k[1] == "stream/live-curve"),
    ("live-curves gMA+gPA", lambda k: k[1] == "live-curves"),
    ("/live/market (web) gMA+gPA", lambda k: k[1] == "api /live/market"),
    ("/ext/.../live/market gMA+gPA", lambda k: k[1] == "api /ext/v1/site/api /live/market"),
    ("chart routes (web+ext+utilities)", lambda k: k[0] == "api" and ("/chart" in k[1])),
    ("/pro/trades/pro-trades (all methods)", lambda k: k[1] == "api /pro/trades/pro-trades"),
    ("/pro/trades (all methods)", lambda k: k[1] == "api /pro/trades"),
    ("stream/pro-trades", lambda k: k[1] == "stream/pro-trades"),
    ("api unlabelled", lambda k: k[0] == "api" and k[1] == "api"),
    ("wallet-names (+route)", lambda k: "wallet-names" in k[1]),
    ("/subscription/*", lambda k: k[1].startswith("api /subscription")),
    ("/portfolio/*", lambda k: k[1].startswith("api /portfolio")),
    ("/mcp", lambda k: k[1] == "api /mcp"),
    ("/pro/trade/* (build, position, fee, costs...)", lambda k: k[1].startswith("api /pro/trade/")),
    ("api total", lambda k: k[0] == "api"),
]:
    show(name, series(pred))

print("== worker MintSupplies callers (gMA)")
ms = series(lambda k: k[2] == "getMultipleAccounts" and k[1] in ("scan/marketRefresh", "fast-match", "scan/viewedRefresh", "candidate-watch", "live-price", "entry-fast-path/marketRefresh"))
m6 = show("MintSupplies total (worker)", ms)
for n in ("scan/marketRefresh", "fast-match", "scan/viewedRefresh", "candidate-watch", "live-price", "entry-fast-path/marketRefresh"):
    show("  " + n, series(lambda k, n=n: k[1] == n and k[2] == "getMultipleAccounts"))

print("== other")
for name, pred in [
    ("candle-chain-fill", lambda k: k[1] == "candle-chain-fill"),
    ("trade-canary", lambda k: k[1] == "trade-canary"),
    ("launch-screen", lambda k: k[1] == "launch-screen"),
    ("scan/onChainHolders + fast path", lambda k: k[1] in ("scan/onChainHolders", "entry-fast-path/onChainHolders")),
    ("scan/staleHolderLists", lambda k: k[1] == "scan/staleHolderLists"),
    ("holders stream", lambda k: k[1] == "stream/holders-curves-burns/holders"),
    ("launches stream", lambda k: k[1] == "stream/holders-curves-burns/launches"),
    ("curves stream", lambda k: k[1] == "stream/holders-curves-burns/curves"),
    ("slots", lambda k: k[1] == "stream/holders-curves-burns/slots"),
]:
    show(name, series(pred))
