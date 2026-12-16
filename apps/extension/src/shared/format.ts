/**
 * A dollar amount, short: "$840", "$12.4K", "$3.1M", "$1.2B". One formatter for the panel, the
 * rings' pills and tooltips, and the worker's notifications (extension bug scan 2026-12-16): the
 * five copies each picked the unit before rounding, so $999,960 read "$1000.0K" and $999.6
 * "$1000". The unit is picked after rounding here, so a value rounding up moves to the next one.
 * `kDigits` is the decimals shown in thousands (the pills show none).
 */
export function usdShort(value: number, kDigits = 1): string {
  if (!Number.isFinite(value)) return "–";
  if (Number((value / 1e6).toFixed(1)) >= 1000) return `$${(value / 1e9).toFixed(1)}B`;
  if (Number((value / 1e3).toFixed(kDigits)) >= 1000) return `$${(value / 1e6).toFixed(1)}M`;
  if (Math.round(value) >= 1000) return `$${(value / 1e3).toFixed(kDigits)}K`;
  return `$${Math.round(value)}`;
}
