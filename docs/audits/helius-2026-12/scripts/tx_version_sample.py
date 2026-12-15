#!/usr/bin/env python3
"""Probe: what share of recent Pump.fun program transactions (and of its creates) fail getTransaction at
maxSupportedTransactionVersion 0 and load at 1? Free public RPC only; prints counts, no transaction data.
Usage: python3 -I -u tx_version_sample.py [n]"""
import json, sys, time, urllib.request
RPC = "https://api.mainnet-beta.solana.com"
PUMP = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"
def call(method, params):
    req = urllib.request.Request(RPC, data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                                 headers={"content-type": "application/json"})
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except Exception as e:  # 429s and dropped tunnels on the shared public endpoint
            time.sleep(3 * (attempt + 1))
    raise SystemExit(f"gave up on {method}")
n = int(sys.argv[1]) if len(sys.argv) > 1 else 60
sigs = [s["signature"] for s in call("getSignaturesForAddress", [PUMP, {"limit": 1000}])["result"] if not s.get("err")]
step = max(1, len(sigs) // n)
tally = {"v0_ok": 0, "v0_32015": 0, "v0_other": 0, "v1_ok_after_32015": 0, "creates": 0, "creates_v0_fail": 0, "versions": {}}
for sig in sigs[::step][:n]:
    r0 = call("getTransaction", [sig, {"encoding": "json", "commitment": "confirmed", "maxSupportedTransactionVersion": 0}]); time.sleep(1.0)
    tx = None; failed0 = False
    if "error" in r0:
        if r0["error"].get("code") == -32015: tally["v0_32015"] += 1; failed0 = True
        else: tally["v0_other"] += 1; continue
        r1 = call("getTransaction", [sig, {"encoding": "json", "commitment": "confirmed", "maxSupportedTransactionVersion": 1}]); time.sleep(1.0)
        if "error" not in r1 and r1.get("result"): tally["v1_ok_after_32015"] += 1; tx = r1["result"]
    else:
        tally["v0_ok"] += 1; tx = r0.get("result")
    if not tx: continue
    v = str(tx.get("version")); tally["versions"][v] = tally["versions"].get(v, 0) + 1
    logs = (tx.get("meta") or {}).get("logMessages") or []
    if any(l.startswith("Program log: Instruction: Create") for l in logs):
        tally["creates"] += 1; tally["creates_v0_fail"] += failed0
print(json.dumps(tally))
