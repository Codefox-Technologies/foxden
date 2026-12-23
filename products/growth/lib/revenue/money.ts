/**
 * Amounts are in hundredths, whatever the currency (Fennec keeps every currency so: 1,000 JPY is 100000). Never
 * converted, never summed across currencies; a list leads with Fennec's default currency.
 */

export interface MoneyLike {
  minor: number;
  currency: string;
}

export function moneyWords(m: MoneyLike): string {
  const major = m.minor / 100;
  const places = Math.abs(major) >= 1000 || Number.isInteger(major) ? 0 : 2;
  return `${major.toLocaleString("en-GB", { minimumFractionDigits: places, maximumFractionDigits: places })} ${m.currency}`;
}

export function moneyList(list: readonly MoneyLike[]): string {
  if (!list.length) return `0`;
  const words = list.map(moneyWords);
  return words.length === 1 ? words[0]! : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}
