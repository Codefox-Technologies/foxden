import { formatCentimes } from "@/common/money";
import type { CurrencyTotal } from "@/modules/reporting/service";

/**
 * The dashboard panels' two number formats. The panels are the built-in
 * dashboard's pieces (page.tsx renders them), one component each so another
 * dashboard can draw the same panel from the same reporting result.
 */

export const pctLabel = (n: number | null, digits = 0) => (n === null ? "—" : `${n.toFixed(digits)}%`);

/** Money split by currency — USD and AED are never added, so both are shown. */
export const moneyLine = (vs: CurrencyTotal[]) =>
  vs.length ? vs.map((v) => formatCentimes(v.valueCentimes, v.currency)).join(" · ") : "—";
