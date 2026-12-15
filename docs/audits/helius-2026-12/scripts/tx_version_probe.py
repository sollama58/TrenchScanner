#!/usr/bin/env python3
"""Probe: does a Pump.fun coin's oldest transaction fail getTransaction at maxSupportedTransactionVersion 0?
Uses the free public RPC only. Usage: python3 -I tx_version_probe.py <mint> [<mint> ...]"""
import json, sys, time, urllib.request
RPC = "https://api.mainnet-beta.solana.com"
def call(method, params):
    req = urllib.request.Request(RPC, data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                                 headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)
for mint in sys.argv[1:]:
    before, oldest = None, None
    for _ in range(10):
        opts = {"limit": 1000, **({"before": before} if before else {})}
        page = call("getSignaturesForAddress", [mint, opts]).get("result") or []
        time.sleep(1.2)
        if not page: break
        oldest = page[-1]; before = oldest["signature"]
        if len(page) < 1000: break
    else:
        print(mint[:6], "too much history"); continue
    if not oldest: print(mint[:6], "no sigs"); continue
    res = []
    for v in (0, 1):
        r = call("getTransaction", [oldest["signature"], {"encoding": "json", "commitment": "confirmed", "maxSupportedTransactionVersion": v}])
        time.sleep(1.2)
        res.append(f"v{v}: " + (f"error {r['error'].get('code')} {r['error'].get('message','')[:70]}" if "error" in r else f"ok version={(r.get('result') or {}).get('version')}"))
    print(mint[:6] + "..", " | ".join(res))
