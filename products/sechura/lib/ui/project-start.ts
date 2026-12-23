import { parseTsv } from "./clipboard";

/** Client-safe. A name or a date it can't read is kept as typed, never dropped. */
export interface Pasted { what: string; who: string; when: string }

const BULLET = /^\s*(?:[-*•–]\s+|\d{1,3}[.)]\s+|\[[ xX]?\]\s*)/;
const HEADER = /^(tasks?|what|title|item|to ?do|action)$/i;
/** For a paste of two columns. */
const DATEISH = /\d|^(today|tomorrow|next\b|(mon|tues|wednes|thurs|fri|satur|sun)day)/i;

/** Null when it is one plain line (an ordinary paste). */
export function pastedTasks(text: string): Pasted[] | null {
  if (!/[\n\t]/.test(text.replace(/\r\n?/g, "\n").replace(/\n+$/, ""))) return null;
  let rows = (text.includes("\t") ? parseTsv(text) : text.split(/\r\n?|\n/).map((l) => [l]))
    .map((r) => r.map((c) => c.replace(/\s+/g, " ").trim()))
    .filter((r) => r.some(Boolean));
  if (rows.length > 1 && rows[0]!.length > 1 && HEADER.test(rows[0]![0]!)) rows = rows.slice(1);
  const columns = Math.max(0, ...rows.map((r) => r.length));
  const second = rows.map((r) => r[1] ?? "").filter(Boolean);
  const dated = columns === 2 && second.filter((c) => DATEISH.test(c)).length * 2 > second.length;
  return rows.map((r) => ({
    what: (r[0] ?? "").replace(BULLET, ""),
    who: dated ? "" : r[1] ?? "",
    when: dated ? r[1] ?? "" : r[2] ?? "",
  }));
}

/** "3-Oct", "Oct 3", "3rd October", "5-Jan-27". */
export function plainDay(text: string): string {
  return text.trim()
    .replace(/^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+/i, "")
    .replace(/\b(\d{1,2})(?:st|nd|rd|th)\b/i, "$1")
    .replace(/^([a-z]{3,})\.?[\s-]+(\d{1,2})\b,?/i, "$2 $1")
    .replace(/^(\d{1,2})[\s-]+([a-z]{3,})\.?(?:[\s,-]+(\d{2}|\d{4}))?$/i, (_, d, m, y) => `${d} ${m}${y ? ` ${y.length === 2 ? `20${y}` : y}` : ""}`);
}

/** Their name or email, or a first name only one person has. */
export function personNamed<T extends { name: string; email: string }>(people: readonly T[], typed: string): T | undefined {
  const t = typed.trim().toLowerCase();
  if (!t) return undefined;
  const only = (hits: T[]) => (hits.length === 1 ? hits[0] : undefined);
  return only(people.filter((p) => p.email.toLowerCase() === t)) ?? only(people.filter((p) => p.name.toLowerCase() === t))
    ?? only(people.filter((p) => p.name.toLowerCase().split(/\s+/)[0] === t));
}
