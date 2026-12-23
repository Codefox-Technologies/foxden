/** lib/core/recurrence reads the RRULE. */
export const REPEATS: Array<[string, string]> = [
  ["FREQ=DAILY", "Every day"], ["FREQ=WEEKLY", "Every week"], ["FREQ=WEEKLY;INTERVAL=2", "Every two weeks"],
  ["FREQ=MONTHLY", "Every month"], ["FREQ=MONTHLY;BYMONTHDAY=-1", "The last day of every month"],
  ["FREQ=MONTHLY;INTERVAL=3", "Every three months"], ["FREQ=MONTHLY;INTERVAL=6", "Every six months"], ["FREQ=YEARLY", "Every year"],
];

/** One of the choices above, a plain frequency and interval, else the rule as written. */
export function repeatWords(rrule: string): string {
  const known = REPEATS.find(([r]) => r === rrule);
  if (known) return known[1];
  const m = /^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(?:;INTERVAL=(\d+))?$/.exec(rrule);
  if (!m) return rrule;
  const unit = ({ DAILY: "day", WEEKLY: "week", MONTHLY: "month", YEARLY: "year" } as const)[m[1] as "DAILY"];
  return Number(m[2] ?? 1) === 1 ? `Every ${unit}` : `Every ${m[2]} ${unit}s`;
}
