/**
 * One touch per person, UTC day and same-day key counts: the earliest. Shares and values are split by the largest
 * remainder, so a deal's shares sum to exactly 1 and its values to exactly its value. Brought: its first touch came
 * before the deal was opened. Helped: every touch came after.
 */

export const MODELS = ["first", "last", "linear"] as const;
export type Model = (typeof MODELS)[number];
export type DealKind = "brought" | "helped" | "none";

export interface CreditTouch {
  id: number;
  at: Date;
  contactId: string;
  /** The touch's UTC day, `YYYY-MM-DD`. */
  day: string;
  /** The same-day key (channel, campaign and thing). */
  sameDay: string;
}

export interface CreditDeal {
  openedAt: Date;
  wonAt: Date;
  /** In minor units; null when Fennec holds no value. */
  valueMinor: number | null;
}

export interface CreditLine {
  touchId: number;
  /** Eight decimals, as text, exact. */
  share: string;
  /** Four decimals of a minor unit, as text, exact; null for a deal with no value. */
  valueMinor: string | null;
}

export interface DealCredit {
  kind: DealKind;
  touches: CreditTouch[];
  firstAt: Date | null;
  lastAt: Date | null;
  credit: Record<Model, CreditLine[]>;
}

const SHARE_SCALE = 100_000_000n;
const VALUE_SCALE = 10_000n;
const DAY_MS = 86_400_000;

/** `total` split into `n` whole parts as equal as can be, the remainder going one each to the first parts. */
function split(total: bigint, n: number): bigint[] {
  if (total < 0n) return split(-total, n).map((x) => -x);
  const parts = BigInt(n);
  const base = total / parts;
  const left = Number(total - base * parts);
  return Array.from({ length: n }, (_, i) => base + (i < left ? 1n : 0n));
}

/** A whole number of `scale`ths, written as a decimal with the scale's places. */
function decimal(units: bigint, scale: bigint): string {
  const places = scale.toString().length - 1;
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(places, "0");
  return `${negative ? "-" : ""}${whole}.${frac}`;
}

/** The touches that count for a deal: inside its window, one per same-day key, in time order. */
export function dealTouches(deal: Pick<CreditDeal, "openedAt" | "wonAt">, touches: readonly CreditTouch[], lookbackDays: number): CreditTouch[] {
  const from = deal.openedAt.getTime() - lookbackDays * DAY_MS;
  const to = deal.wonAt.getTime();
  const inOrder = touches.filter((t) => t.at.getTime() >= from && t.at.getTime() <= to).sort((a, b) => a.at.getTime() - b.at.getTime() || a.id - b.id);
  const seen = new Set<string>();
  const kept: CreditTouch[] = [];
  for (const t of inOrder) {
    const key = `${t.contactId}\u0000${t.day}\u0000${t.sameDay}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(t);
  }
  return kept;
}

function lines(model: Model, touches: CreditTouch[], valueMinor: number | null): CreditLine[] {
  const chosen = model === "first" ? [touches[0]!] : model === "last" ? [touches.at(-1)!] : touches;
  const shares = split(SHARE_SCALE, chosen.length);
  const values = valueMinor === null ? null : split(BigInt(valueMinor) * VALUE_SCALE, chosen.length);
  return chosen.map((t, i) => ({ touchId: t.id, share: decimal(shares[i]!, SHARE_SCALE), valueMinor: values ? decimal(values[i]!, VALUE_SCALE) : null }));
}

export function creditDeal(deal: CreditDeal, touches: readonly CreditTouch[], lookbackDays: number): DealCredit {
  const kept = dealTouches(deal, touches, lookbackDays);
  if (!kept.length) return { kind: "none", touches: [], firstAt: null, lastAt: null, credit: { first: [], last: [], linear: [] } };
  const kind: DealKind = kept[0]!.at.getTime() < deal.openedAt.getTime() ? "brought" : "helped";
  return {
    kind,
    touches: kept,
    firstAt: kept[0]!.at,
    lastAt: kept.at(-1)!.at,
    credit: { first: lines("first", kept, deal.valueMinor), last: lines("last", kept, deal.valueMinor), linear: lines("linear", kept, deal.valueMinor) },
  };
}
