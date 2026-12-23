/**
 * Money is bigint cents serialized as strings at every boundary. The currencies an instance bills in are a
 * setting (`modules/settings/registry.ts`); this is only the fallback, and the label `formatCentimes` uses
 * when the caller passes none: it runs in client components, so it cannot read the table.
 */

// One currency until an instance names its own.
export const FALLBACK_CURRENCIES = ["USD"] as const;
type Currency = (typeof FALLBACK_CURRENCIES)[number];
export const FALLBACK_CURRENCY: Currency = "USD";

/**
 * Whichever of "." and "," appears last is the decimal separator; the other is grouping. Never just delete
 * commas: "1 234,56" would become a hundred times the amount. A lone comma is decimal only when one or two
 * digits follow it: "1,234" is a thousand. Several commas mean grouping. Also strips currency symbols and
 * stray text, because this is the *import* boundary; {@link parseAmountToCentimes} stays strict.
 */
export function normalizeImportedAmount(raw: string): string {
  // Only the sign, the digits and the two separators carry meaning.
  const cleaned = raw.replace(/[^\d.,-]/g, "").trim();
  if (cleaned === "") return "";

  const lastDot = cleaned.lastIndexOf(".");
  const lastComma = cleaned.lastIndexOf(",");

  if (lastDot >= 0 && lastComma >= 0) {
    return lastComma > lastDot
      ? cleaned.replace(/\./g, "").replace(",", ".")
      : cleaned.replace(/,/g, "");
  }
  if (lastComma >= 0) {
    const decimals = cleaned.length - lastComma - 1;
    const grouped = cleaned.indexOf(",") !== lastComma;
    return !grouped && decimals >= 1 && decimals <= 2
      ? cleaned.replace(",", ".")
      : cleaned.replace(/,/g, "");
  }
  return cleaned;
}

/**
 * Throws on invalid input. The separator rule is {@link normalizeImportedAmount}'s, but anything outside
 * digits, separators, sign and whitespace is refused here rather than quietly discarded.
 */
export function parseAmountToCentimes(input: string): bigint {
  // No "+": the normalizer would silently DELETE it, and "12000+3000" would become 120 003 000.
  if (!/^[\s\d.,-]+$/.test(input)) {
    throw new Error(`Invalid amount: ${input}`);
  }
  const cleaned = normalizeImportedAmount(input);
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) {
    throw new Error(`Invalid amount: ${input}`);
  }
  const negative = cleaned.startsWith("-");
  const [wholeRaw, fracRaw = ""] = cleaned.replace("-", "").split(".");
  const frac = fracRaw.padEnd(2, "0");
  const centimes = BigInt(wholeRaw || "0") * 100n + BigInt(frac || "0");
  return negative ? -centimes : centimes;
}

/**
 * 1250050n gives "12 500.50". A whole amount drops its ".00" on screen; `padCents` keeps it, for the
 * printed quote. Always two places, because every currency is held in cents: a zero-decimal currency such
 * as JPY pads to "1 000.00 JPY".
 */
export function formatCentimes(
  centimes: bigint | string,
  currency: string = FALLBACK_CURRENCY,
  { padCents = false }: { padCents?: boolean } = {},
): string {
  const value = typeof centimes === "string" ? BigInt(centimes) : centimes;
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, "0");
  const wholeStr = whole
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const amount = frac === "00" && !padCents ? wholeStr : `${wholeStr}.${frac}`;
  return `${negative ? "−" : ""}${amount} ${currency}`;
}

/**
 * For chart gridlines: "USD 4.2k", "ZAR 1.5m". A plain number because chart scales are floats; an amount
 * goes through {@link formatCentimes}. Thousands keep one decimal, or 500-unit steps print uneven labels.
 * No currency prints the bare number.
 */
export function compactMoney(centimes: number, currency?: string | null): string {
  const units = Math.round(centimes / 100);
  const abs = Math.abs(units);
  const short =
    abs >= 1_000_000
      ? `${(units / 1_000_000).toFixed(units % 1_000_000 === 0 ? 0 : 1)}m`
      : abs >= 1_000
        ? `${(units / 1_000).toFixed(units % 1_000 === 0 ? 0 : 1)}k`
        : String(units);
  return currency ? `${currency} ${short}` : short;
}

/** Never adds two currencies. Null and zero values are skipped; largest first. */
export function sumByCurrency(
  deals: Array<{ valueCentimes: string | bigint | null; currency: string }>,
): Array<{ currency: string; total: bigint }> {
  const totals = new Map<string, bigint>();
  for (const d of deals) {
    if (d.valueCentimes === null) continue;
    const v = typeof d.valueCentimes === "string" ? BigInt(d.valueCentimes) : d.valueCentimes;
    if (v === 0n) continue;
    totals.set(d.currency, (totals.get(d.currency) ?? 0n) + v);
  }
  return [...totals.entries()]
    .map(([currency, total]) => ({ currency, total }))
    .sort((a, b) => (a.total < b.total ? 1 : a.total > b.total ? -1 : 0));
}
