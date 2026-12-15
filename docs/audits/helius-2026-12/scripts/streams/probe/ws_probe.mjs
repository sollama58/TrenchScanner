// Probe: accountSubscribe message sizes on the free public websocket (no key), per config:
// base64 full, base64 with dataSlice {0,115}, base64+zstd. Usage: node ws_probe.mjs <mints file> <seconds>
import fs from "node:fs";
const core = await import("/home/user/TrenchScanner/packages/core/dist/index.js");
const mints = fs.readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean);
const secs = Number(process.argv[3] ?? 60);
const curves = mints.map((m) => core.pumpCurveAddressOf(m)).filter(Boolean);
const configs = {
  full: { commitment: "confirmed", encoding: "base64" },
  slice: { commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 115 } },
  zstd: { commitment: "confirmed", encoding: "base64+zstd" },
};
const ws = new WebSocket("wss://api.mainnet-beta.solana.com");
const reqCfg = new Map(),
  subCfg = new Map();
const stats = Object.fromEntries(
  Object.keys(configs).map((k) => [k, { msgs: 0, bytes: 0, sample: null, decodedOk: 0 }]),
);
let id = 1,
  answers = 0,
  errors = [];
ws.addEventListener("open", () => {
  for (const c of curves)
    for (const [name, cfg] of Object.entries(configs)) {
      reqCfg.set(id, name);
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: id++, method: "accountSubscribe", params: [c, cfg] }));
    }
  setTimeout(() => {
    ws.close();
  }, secs * 1000);
});
ws.addEventListener("message", (e) => {
  const raw = String(e.data);
  const m = JSON.parse(raw);
  if (typeof m.id === "number") {
    answers += 1;
    if (typeof m.result === "number") subCfg.set(m.result, reqCfg.get(m.id));
    else errors.push(m.error?.message);
    return;
  }
  if (m.method !== "accountNotification") return;
  const name = subCfg.get(m.params.subscription);
  const s = stats[name];
  s.msgs += 1;
  s.bytes += raw.length;
  if (!s.sample) s.sample = raw.length;
  if (name !== "zstd") {
    const st = core.decodeCurve(m.params.result.value.data[0]);
    if (st) s.decodedOk += 1;
  }
});
ws.addEventListener("close", () => {
  for (const [k, s] of Object.entries(stats)) s.avgBytes = s.msgs ? Math.round(s.bytes / s.msgs) : null;
  console.log(
    JSON.stringify(
      { curves: curves.length, answers, errors: [...new Set(errors)].slice(0, 3), stats },
      null,
      1,
    ),
  );
  process.exit(0);
});
ws.addEventListener("error", (e) => {
  console.log("ws error", String(e.message ?? e));
});
