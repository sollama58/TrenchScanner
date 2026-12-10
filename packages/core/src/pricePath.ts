import { gunzipSync, gzipSync } from "node:zlib";

/**
 * The packed form of a stored price path (PricePathRecord.data), written by the worker's price
 * path recorder and read by the exit lab, the coin simulator and the diagnostics API's
 * /stats/ops/price-paths (2026-12-10: the API could not read a path, so a desk replay had no
 * second-level prices to run on). Here so both the worker and the API share one format.
 */

/** One second of a path: its offset from the start, close price, net quote in (SOL) and changes. */
export interface PathSecond {
  sec: number;
  price: number;
  netSol: number;
  changes: number;
}

/**
 * Packs rows as: a float64 base price, then per row a uint32 second offset, a float32 price over
 * the base, a float32 net SOL and a uint16 change count (14 bytes), then gzips it.
 */
export function packPath(rows: readonly PathSecond[]): Buffer {
  const base = rows[0]?.price ?? 1;
  const buf = Buffer.alloc(8 + rows.length * 14);
  buf.writeDoubleLE(base, 0);
  rows.forEach((r, i) => {
    const o = 8 + i * 14;
    buf.writeUInt32LE(r.sec, o);
    buf.writeFloatLE(r.price / base, o + 4);
    buf.writeFloatLE(r.netSol, o + 8);
    buf.writeUInt16LE(Math.min(65_535, Math.max(0, r.changes)), o + 12);
  });
  return gzipSync(buf, { level: 9 });
}

/** The reverse of packPath (prices back to absolute, to float32 precision). */
export function unpackPath(data: Buffer): PathSecond[] {
  const buf = gunzipSync(data);
  const base = buf.readDoubleLE(0);
  const out: PathSecond[] = [];
  for (let o = 8; o + 14 <= buf.length; o += 14) {
    out.push({
      sec: buf.readUInt32LE(o),
      price: buf.readFloatLE(o + 4) * base,
      netSol: buf.readFloatLE(o + 8),
      changes: buf.readUInt16LE(o + 12),
    });
  }
  return out;
}
