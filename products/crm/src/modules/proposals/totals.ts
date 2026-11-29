/**
 * What a quote comes to.
 *
 * All of it is integer arithmetic on bigints. A line is
 *
 *     quantity × unit price × (1 − line discount)
 *
 * and the quote is the sum of those, times (1 − overall discount). Doing that
 * in floating point would drift a cent at a time across a long quote and the
 * customer would be the one to notice, so the two fractional inputs are scaled
 * to integers first: quantity is `numeric(12,3)` so it becomes thousandths,
 * and a percentage is `numeric(5,2)` so it becomes basis points.
 *
 * Rounding is half away from zero, applied once per line and once at the end —
 * the same rule a spreadsheet uses, so a customer checking the arithmetic by
 * hand gets our number.
 */

/** Read a fixed-point decimal string ("2.500", "-12.50") as a scaled integer. */
export function scaledInt(value: string, decimals: number): bigint {
  const trimmed = value.trim();
  const match = /^(-?)(\d*)(?:\.(\d*))?$/.exec(trimmed);
  if (!match || (match[2] === "" && (match[3] ?? "") === "")) {
    throw new Error(`Not a number: ${value}`);
  }
  const [, sign, whole = "", frac = ""] = match;
  // Longer fractions than the column holds are truncated, not rounded: the
  // value came out of a numeric column of exactly this scale, so a longer one
  // is a caller passing something the database would have rounded anyway.
  const padded = frac.padEnd(decimals, "0").slice(0, decimals);
  const magnitude = BigInt(`${whole || "0"}${padded}`);
  return sign === "-" ? -magnitude : magnitude;
}

/** Divide, rounding half away from zero. */
function divRound(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  const rounded = (abs + denominator / 2n) / denominator;
  return negative ? -rounded : rounded;
}

export interface QuoteLineAmounts {
  /** numeric(12,3) as it comes back from the driver. */
  quantity: string;
  unitPriceCentimes: bigint;
  /** numeric(5,2) as it comes back from the driver. */
  discountPct: string;
  /** This line's own tax rate, numeric(5,2); null or absent is the quote's (DEAL-13). */
  taxPct?: string | null;
}

/** What one line comes to, after its own discount. */
export function lineTotalCentimes(line: QuoteLineAmounts): bigint {
  const qtyMilli = scaledInt(line.quantity, 3);
  const discountBps = scaledInt(line.discountPct, 2);
  // 1000 for the quantity's thousandths × 10 000 for the discount's basis points.
  return divRound(line.unitPriceCentimes * qtyMilli * (10_000n - discountBps), 10_000_000n);
}

interface QuoteTotals {
  /** The lines added up, each already carrying its own discount. */
  subtotalCentimes: bigint;
  /** What the overall discount takes off the subtotal. */
  discountCentimes: bigint;
  /** The net: after the overall discount, before tax. */
  totalCentimes: bigint;
  /** The tax on the net: the sum of `taxes`. Zero when no line is taxed. */
  taxCentimes: bigint;
  /** The tax at each rate the lines carry, highest rate first; one entry while they share the quote's. */
  taxes: Array<{ pct: string; taxCentimes: bigint }>;
  /** What the customer pays. */
  grandTotalCentimes: bigint;
}

/**
 * What the whole quote comes to: the overall discount, then the tax.
 *
 * Tax is charged on the post-discount net, never per line: a per-line pass
 * would round once more per line for nothing a customer could see. A line may
 * carry its own rate (DEAL-13); the lines that share a rate are then taxed
 * together, each rate's subtotal taken through the overall discount and
 * rounded once, as an invoice's tax summary does. While every line is at one
 * rate, the quote's by default, that is exactly the single tax it always was.
 * The grand total is derived by ADDITION for the same reason
 * `discountCentimes` is derived by subtraction: the rows on the printed page
 * have to add up exactly, not nearly.
 */
export function quoteTotals(
  lines: QuoteLineAmounts[],
  overallDiscountPct: string,
  taxPct = "0",
): QuoteTotals {
  const discountBps = scaledInt(overallDiscountPct, 2);
  const net = (amount: bigint) => divRound(amount * (10_000n - discountBps), 10_000n);
  // Lines by rate, keyed in basis points so "20" and "20.00" are one rate.
  const byRate = new Map<bigint, { pct: string; subtotal: bigint }>();
  let subtotalCentimes = 0n;
  for (const line of lines) {
    const amount = lineTotalCentimes(line);
    subtotalCentimes += amount;
    const pct = line.taxPct ?? taxPct;
    const bps = scaledInt(pct, 2);
    const group = byRate.get(bps) ?? { pct, subtotal: 0n };
    group.subtotal += amount;
    byRate.set(bps, group);
  }
  const totalCentimes = net(subtotalCentimes);
  const taxes = [...byRate.entries()]
    .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
    .map(([bps, group]) => ({ pct: group.pct, taxCentimes: divRound(net(group.subtotal) * bps, 10_000n) }))
    .filter((t) => t.taxCentimes !== 0n);
  const taxCentimes = taxes.reduce((sum, t) => sum + t.taxCentimes, 0n);
  return {
    subtotalCentimes,
    discountCentimes: subtotalCentimes - totalCentimes,
    totalCentimes,
    taxCentimes,
    taxes,
    grandTotalCentimes: totalCentimes + taxCentimes,
  };
}
