/**
 * Money is bigint cents serialized as strings at every boundary
 * (house convention).
 *
 * The currencies an instance actually bills in are a SETTING now
 * (`modules/settings/registry.ts`) — one instance bills in USD and AED, another in
 * ZAR, and neither should need the other's deploy. What is left here is the
 * fallback an instance gets before anybody configures one, and the value
 * `formatCentimes` labels an amount with when the caller has nothing to pass:
 * formatting runs in client components, so it has to stay synchronous and
 * cannot reach the table. A currency in the wrong label is a cosmetic bug; a
 * currency the workspace cannot select is a client it cannot bill.
 */

// One currency until an instance names its own (Anselm): Codefox's
// USD and AED are a row on its own instance now (migration 0138).
export const FALLBACK_CURRENCIES = ["USD"] as const;
type Currency = (typeof FALLBACK_CURRENCIES)[number];
export const FALLBACK_CURRENCY: Currency = "USD";

/**
 * Whichever of "." and "," appears last is the decimal separator; the other is
 * grouping.
 *
 * Our own convention is that a comma groups thousands, and the parser below
 * used to simply delete every comma. A South African or French export — and a
 * South African or French colleague typing into a form — writes "1 234,56",
 * where the comma is the DECIMAL point. Deleting it turns 1 234.56 into
 * 123 456: a hundred times the amount, silently, with no error and nothing in
 * the string left to notice.
 *
 * A lone comma is decimal only when one or two digits follow it and nothing
 * else — "1,234" is a thousand, "1,23" is one and a bit. Several commas mean
 * grouping however few digits trail the last one.
 *
 * This is deliberately more forgiving than {@link parseAmountToCentimes}: it
 * also strips currency symbols and stray text, because it is the *import*
 * boundary, where the cell was written by somebody else's ERP. The form
 * boundary stays strict — see the guard below.
 */
export function normalizeImportedAmount(raw: string): string {
  // Currency symbols and non-breaking spaces ride along in exports; the sign,
  // the digits and the two separators are all that carry meaning.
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
 * Parse a user-entered amount ("12 500.50", "12 500,50") into centimes. Throws
 * on invalid input.
 *
 * The separator rule is {@link normalizeImportedAmount}'s. What is NOT shared
 * is the tolerance for stray characters: an amount typed into a form has to be
 * an amount, so anything outside digits, separators, sign and whitespace is
 * refused here rather than quietly discarded. "100 units" is a mistake worth
 * telling somebody about; "R 1 234,56" in a spreadsheet cell is not, and the
 * importer calls the normalizer itself before it gets here.
 */
export function parseAmountToCentimes(input: string): bigint {
  // No "+". The normalizer keeps only digits, separators and "-", so a "+" that
  // passed this guard would be silently DELETED rather than parsed, and
  // "12000+3000" would become 120 003 000 — a different amount, accepted
  // without complaint. That is the same class of quiet wrongness this function
  // is being fixed for.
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
 * Format centimes for display: 1250050n → "12 500.50". A whole amount drops its
 * ".00" on screen ("150 000 USD"); `padCents` keeps it, for the printed quote,
 * where "3 963 GBP" sat over "792.60 GBP" in one column.
 *
 * ponytail: padding is always two places, because every currency is held in
 * cents (parseAmountToCentimes multiplies by 100 whatever the code). A
 * zero-decimal currency such as JPY or KRW pads to "1 000.00 JPY"; read the
 * places from Intl.NumberFormat's maximumFractionDigits if one is billed in.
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
 * A gridline's number, short enough to read down the side of a chart:
 * "USD 4.2k", "ZAR 1.5m". Takes a plain number because chart scales are
 * floats; a figure a person reads as an amount goes through
 * {@link formatCentimes} instead.
 *
 * Thousands keep one decimal. Rounded to whole thousands, an axis ruled at
 * 500-unit steps printed 1 500 as "2k" — evenly spaced gridlines carrying
 * uneven numbers, on the charts whose subject is money. No currency (a chart
 * with nothing to name) prints the bare number.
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

/**
 * Sum deal values grouped by currency. Adding two currencies' centimes into
 * one figure is meaningless, so totals stay per-currency. Null/zero
 * values are skipped; result is ordered by magnitude (largest first).
 */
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
