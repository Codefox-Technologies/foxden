/**
 * Integer arithmetic on bigints only: floating point drifts cents across a long quote. Quantity
 * `numeric(12,3)` becomes thousandths and a percentage `numeric(5,2)` basis points. Rounding is half away
 * from zero, once per line and once at the end, as a spreadsheet does.
 */

/** A fixed-point decimal string ("2.500", "-12.50"). */
export function scaledInt(value: string, decimals: number): bigint {
  const trimmed = value.trim();
  const match = /^(-?)(\d*)(?:\.(\d*))?$/.exec(trimmed);
  if (!match || (match[2] === "" && (match[3] ?? "") === "")) {
    throw new Error(`Not a number: ${value}`);
  }
  const [, sign, whole = "", frac = ""] = match;
  // Longer fractions than the column holds are truncated, not rounded.
  const padded = frac.padEnd(decimals, "0").slice(0, decimals);
  const magnitude = BigInt(`${whole || "0"}${padded}`);
  return sign === "-" ? -magnitude : magnitude;
}

/** Half away from zero. */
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
  /** null or absent is the quote's rate. */
  taxPct?: string | null;
}

export function lineTotalCentimes(line: QuoteLineAmounts): bigint {
  const qtyMilli = scaledInt(line.quantity, 3);
  const discountBps = scaledInt(line.discountPct, 2);
  // 1000 for the quantity's thousandths × 10 000 for the discount's basis points.
  return divRound(line.unitPriceCentimes * qtyMilli * (10_000n - discountBps), 10_000_000n);
}

interface QuoteTotals {
  /** The lines added up, each already carrying its own discount. */
  subtotalCentimes: bigint;
  discountCentimes: bigint;
  /** The net: after the overall discount, before tax. */
  totalCentimes: bigint;
  /** The tax on the net: the sum of `taxes`. Zero when no line is taxed. */
  taxCentimes: bigint;
  /** The tax at each rate the lines carry, highest rate first; one entry while they share the quote's. */
  taxes: Array<{ pct: string; taxCentimes: bigint }>;
  grandTotalCentimes: bigint;
}

/**
 * The overall discount, then tax on the net, never per line. Lines that share a rate are taxed together:
 * each rate's subtotal goes through the overall discount and is rounded once. The grand total is derived
 * by addition and the discount by subtraction, so the printed rows add up exactly.
 */
export function quoteTotals(
  lines: QuoteLineAmounts[],
  overallDiscountPct: string,
  taxPct = "0",
): QuoteTotals {
  const discountBps = scaledInt(overallDiscountPct, 2);
  const net = (amount: bigint) => divRound(amount * (10_000n - discountBps), 10_000n);
  // Keyed in basis points, so "20" and "20.00" are one rate.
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
