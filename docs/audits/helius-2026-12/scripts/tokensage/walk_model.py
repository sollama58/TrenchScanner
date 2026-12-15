#!/usr/bin/env python3
"""TokenSage's creation-time walk (resolver.py:308-343) from its own Helius meter, 24 h to
2026-12-15 17:25 UTC (raw/ts_helius_20261215T172535Z.json). Prints the measured split, the
bounds on pages per walk and give-up walks, and the repeat-walk model:
  successful walks S = getTransaction calls - errors (one per coin: created_at is then stored);
  failing coins F_c = S * q / (1 - q), q = share of walk coins whose create tx is version 1;
  repeat walks R = F_w - F_c (F_w = failing getTransaction calls); R >= 0 caps q at F_w / tx.
Usage: python3 -I walk_model.py <ts_helius.json>"""
import json, math, sys
def wilson(k, n, z=1.96):
    p = k/n; d = 1+z*z/n; c = p + z*z/(2*n); h = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n)); return (c-h)/d, (c+h)/d
d = json.load(open(sys.argv[1]))
m = {x['method']: x for x in d['methods']}
tx, txe = m['getTransaction']['calls_24h'], None
sig = m['getSignaturesForAddress']['calls_24h']
# errors per method over 24 h come from the upstreams file; the helius file has errors_today only
txe = 860  # raw/ts_upstreams_20261215T172535Z.json: solana_rpc.method_errors.getTransaction
total = d['credits']['last_24h']
S = tx - txe
print(f"24h credits {total}; getTransaction {tx} ({txe} errors), getSignaturesForAddress {sig}")
lo, hi = wilson(txe, tx); print(f"error share {txe/tx:.3f} [{lo:.3f}, {hi:.3f}]; probe 26/50 = 0.52 {tuple(round(v,3) for v in wilson(26,50))}")
print(f"walk credits {sig + tx} = {(sig+tx)/total:.1%} of TokenSage's 24 h")
pmax = sig / tx; G = (sig - tx) / 5
print(f"pages per tx-walk in [1, {pmax:.2f}]; give-up walks (5 full pages, no tx) in [0, {G:.0f}] -> [0, {sig-tx}] credits")
for pages in (1.0, pmax):
    print(f"  failing-walk credits at {pages:.2f} pages: {txe + txe*pages:.0f}/day")
qmax = txe / tx
for q in (wilson(26, 50)[0], 0.45, 0.50, 0.52, qmax):
    Fc = S * q / (1 - q); R = max(0.0, txe - Fc)
    print(f"  q={q:.3f}: failing coins {Fc:.0f}/day, walks per failing coin {txe/Fc:.2f}, repeats {R:.0f}/day "
          f"= {R*2:.0f}-{R*(1+pmax):.0f} credits/day")
