import type { CallerContact } from "@/lib/calls/caller-history";

/**
 * The caller tape (plan 02 P2, direction A): a caller's contacts on one rule,
 * a column per month, each contact a block stacked oldest at the bottom.
 * Months are the browser's, like every date on the caller page. At least
 * `minMonths` columns so a new caller still reads as a stretch of time; at most
 * `maxMonths`, with anything older gathered into one "Earlier" column.
 */
export type TapeContact = { interactionId: string; startedAt: string; contact: CallerContact };
export type TapeMonth = { key: string; label: string; contacts: TapeContact[] };

export function monthTape(rows: TapeContact[], now = new Date(), { minMonths = 6, maxMonths = 12 } = {}): TapeMonth[] {
  const index = (d: Date) => d.getFullYear() * 12 + d.getMonth();
  const last = index(now);
  const oldest = rows.reduce((min, r) => Math.min(min, index(new Date(r.startedAt))), last);
  const first = Math.max(last - maxMonths + 1, Math.min(oldest, last - minMonths + 1));
  const months: TapeMonth[] = [];
  if (oldest < first) months.push({ key: "earlier", label: "Earlier", contacts: [] });
  for (let m = first; m <= last; m++) {
    const date = new Date(Math.floor(m / 12), m % 12, 1);
    const withYear = m === first || date.getMonth() === 0;
    months.push({ key: `${date.getFullYear()}-${date.getMonth() + 1}`, contacts: [],
      label: date.toLocaleDateString(undefined, { month: "short", ...(withYear ? { year: "numeric" } : {}) }) });
  }
  const sorted = [...rows].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  for (const row of sorted) {
    const m = index(new Date(row.startedAt));
    (m < first ? months[0] : months[months.length - 1 - Math.max(0, last - m)]).contacts.push(row);
  }
  return months;
}
