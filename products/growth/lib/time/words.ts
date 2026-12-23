import { formatDate } from "@codefox/shared/format";

/**
 * A calendar day ("2026-12-07", no time and no zone) as a person reads it: "7 Dec 2026". An instant is drawn by the
 * library's `LocalTime`, in the reader's zone.
 */
export function dayWords(day: string, opts: { axis?: boolean } = {}): string {
  const words = formatDate(`${day.slice(0, 10)}T00:00:00Z`, { timeZone: "UTC" });
  return opts.axis ? words.replace(/ \d{4}$/, "") : words;
}

export function monthWords(month: string): string {
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month.slice(0, 7)}-01T12:00:00Z`));
}

export function daySpanWords(from: string, to: string): string {
  if (from.slice(0, 10) === to.slice(0, 10)) return dayWords(from);
  const start = dayWords(from);
  return from.slice(0, 4) === to.slice(0, 4) ? `${start.replace(/ \d{4}$/, "")} to ${dayWords(to)}` : `${start} to ${dayWords(to)}`;
}
