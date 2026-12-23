import { formatCentimes } from "@/common/money";
import type { CurrencyTotal } from "@/modules/reporting/service";

export const pctLabel = (n: number | null, digits = 0) => (n === null ? "—" : `${n.toFixed(digits)}%`);

/** Money split by currency: USD and AED are never added. */
export const moneyLine = (vs: CurrencyTotal[]) =>
  vs.length ? vs.map((v) => formatCentimes(v.valueCentimes, v.currency)).join(" · ") : "—";
