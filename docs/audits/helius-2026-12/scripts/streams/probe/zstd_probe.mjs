// Probe: how big is a Pump.fun curve / PumpSwap pool / vault account in base64 vs base64+zstd?
// Public RPC only (no key). Usage: node zstd_probe.mjs <mints file>
import fs from "node:fs";
import zlib from "node:zlib";
const core = await import("/home/user/TrenchScanner/packages/core/dist/index.js");
const RPC = "https://api.mainnet-beta.solana.com";
const mints = fs.readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean);
const curves = mints.map((m) => core.pumpCurveAddressOf(m)).filter(Boolean);
const pools = mints.map((m) => core.pumpSwapPoolOf(m)).filter(Boolean);
async function gma(keys, encoding) {
  const r = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getMultipleAccounts",
      params: [keys, { encoding, commitment: "confirmed" }],
    }),
  });
  return r.json();
}
for (const [name, keys] of [
  ["curves", curves],
  ["pools", pools],
]) {
  const a = await gma(keys, "base64");
  await new Promise((r) => setTimeout(r, 1500));
  const b = await gma(keys, "base64+zstd");
  await new Promise((r) => setTimeout(r, 1500));
  const va = a.result?.value ?? [],
    vb = b.result?.value ?? [];
  let n = 0,
    raw = 0,
    b64 = 0,
    zb64 = 0,
    jsonA = 0,
    jsonB = 0,
    localZ = 0;
  va.forEach((x, i) => {
    const y = vb[i];
    if (!x || !y) return;
    n += 1;
    const bytes = Buffer.from(x.data[0], "base64");
    raw += bytes.length;
    b64 += x.data[0].length;
    zb64 += y.data[0].length;
    jsonA += JSON.stringify(x).length;
    jsonB += JSON.stringify(y).length;
    localZ += zlib.zstdCompressSync(bytes).length;
  });
  console.log(
    JSON.stringify({
      name,
      asked: keys.length,
      found: n,
      avgRawBytes: raw / n,
      avgBase64Chars: b64 / n,
      avgZstdBase64Chars: zb64 / n,
      avgLocalZstdBytes: localZ / n,
      avgValueJsonBase64: jsonA / n,
      avgValueJsonZstd: jsonB / n,
      errA: a.error ?? null,
      errB: b.error ?? null,
    }),
  );
}
// The vaults of the pools found.
const found = await gma(pools, "base64");
const vaults = [];
(found.result?.value ?? []).forEach((x, i) => {
  if (!x) return;
  const v = core.decodePoolVaults?.(x.data[0], mints[i], core.WRAPPED_SOL_MINT);
  if (v && typeof v === "object") vaults.push(v.base, v.quote);
});
if (vaults.length) {
  await new Promise((r) => setTimeout(r, 1500));
  const a = await gma(vaults, "base64");
  await new Promise((r) => setTimeout(r, 1500));
  const b = await gma(vaults, "base64+zstd");
  const va = a.result?.value ?? [],
    vb = b.result?.value ?? [];
  let n = 0,
    raw = 0,
    b64 = 0,
    zb64 = 0;
  va.forEach((x, i) => {
    const y = vb[i];
    if (!x || !y) return;
    n += 1;
    raw += Buffer.from(x.data[0], "base64").length;
    b64 += x.data[0].length;
    zb64 += y.data[0].length;
  });
  console.log(
    JSON.stringify({
      name: "vaults",
      asked: vaults.length,
      found: n,
      avgRawBytes: raw / n,
      avgBase64Chars: b64 / n,
      avgZstdBase64Chars: zb64 / n,
    }),
  );
}
