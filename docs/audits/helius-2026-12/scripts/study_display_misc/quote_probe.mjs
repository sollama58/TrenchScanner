// Which decided coins' Pump.fun curves are quoted in another coin (their market cap then goes
// through MintSupplies), and each mint's supply now vs the launch billion. Public RPC only, no key.
// Usage: node quote_probe.mjs <mints file>. Prints aggregates only.
import fs from "node:fs";
const core = await import("/home/user/TrenchScanner/packages/core/dist/index.js");
const RPC = "https://api.mainnet-beta.solana.com";
const mints = fs.readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean);
async function gma(keys, encoding) {
  for (let attempt = 0; attempt < 4; attempt++) {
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
    if (r.status === 429) {
      await new Promise((s) => setTimeout(s, 5000));
      continue;
    }
    const j = await r.json();
    if (j.result) return j.result.value;
    await new Promise((s) => setTimeout(s, 3000));
  }
  return keys.map(() => undefined);
}
const curveOf = new Map(mints.map((m) => [m, core.pumpCurveAddressOf(m)]));
const quoteCount = new Map();
let noCurveAddr = 0,
  missing = 0,
  decoded = 0,
  nonSol = 0,
  complete = 0;
const supplyBuckets = new Map();
for (let i = 0; i < mints.length; i += 100) {
  const chunk = mints.slice(i, i + 100);
  const keys = chunk.map((m) => curveOf.get(m)).filter(Boolean);
  noCurveAddr += chunk.length - keys.length;
  const vals = await gma(keys, "base64");
  await new Promise((s) => setTimeout(s, 2500));
  vals.forEach((v) => {
    if (!v) {
      missing += 1;
      return;
    }
    const st = core.decodeCurve(Buffer.from(v.data[0], "base64"));
    if (!st) {
      missing += 1;
      return;
    }
    decoded += 1;
    if (st.complete) complete += 1;
    if (!st.quoteIsSol) {
      nonSol += 1;
      quoteCount.set(st.quoteMint ?? "?", (quoteCount.get(st.quoteMint ?? "?") ?? 0) + 1);
    }
  });
  const sup = await gma(chunk, "jsonParsed");
  await new Promise((s) => setTimeout(s, 2500));
  sup.forEach((v) => {
    const info = v?.data?.parsed?.info;
    if (!info) {
      supplyBuckets.set("unread", (supplyBuckets.get("unread") ?? 0) + 1);
      return;
    }
    const s = Number(info.supply) / 10 ** info.decimals / 1e9;
    const b =
      Math.abs(s - 1) <= 0.001
        ? "1B"
        : s < 1 && s >= 0.99
          ? "0.99-0.999B"
          : s < 0.99 && s >= 0.9
            ? "0.9-0.99B"
            : s < 0.9
              ? "<0.9B"
              : ">1B";
    supplyBuckets.set(b, (supplyBuckets.get(b) ?? 0) + 1);
  });
}
console.log(
  JSON.stringify(
    {
      sampled: mints.length,
      noCurveAddr,
      curveMissingOrUndecoded: missing,
      decoded,
      complete,
      nonSolQuoted: nonSol,
      quoteMints: Object.fromEntries(
        [...quoteCount].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k.slice(0, 6) + "…", v]),
      ),
      supplyNow: Object.fromEntries(supplyBuckets),
    },
    null,
    1,
  ),
);
