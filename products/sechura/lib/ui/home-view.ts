import type { QueueTarget } from "@/lib/core/sla/queue";
import { shortDate } from "@codefox/shared/format/index.ts";

/** Client-safe: no server imports. */

export function greeting(hour: number): string {
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

const DAY = 86_400_000;
const utc = (d: string) => Date.parse(`${d}T00:00:00Z`);

/**
 * "Today", "Tomorrow", "Yesterday", a weekday within the week, else "5 Oct" (with the year when it isn't
 * this one).
 */
export function dueLabel(due: string, today: string): string {
  const days = Math.round((utc(due) - utc(today)) / DAY);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  const d = new Date(utc(due));
  if (days > 1 && days < 7) return d.toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  return shortDate(d, { now: utc(today), timeZone: "UTC" });
}

/** "Wednesday 7 October". */
export function longDate(today: string): string {
  return new Date(utc(today)).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}

/** "2 h 10 min", "3 d 4 h": two units at most. */
export function span(ms: number): string {
  const m = Math.max(1, Math.round(Math.abs(ms) / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), rm = m % 60;
  if (h < 24) return rm ? `${h} h ${rm} min` : `${h} h`;
  const d = Math.floor(h / 24), rh = h % 24;
  return rh ? `${d} d ${rh} h` : `${d} d`;
}

/** The deadline can pass between worker ticks: use the same reading for the count, band and target. */
export function targetBreached(target: QueueTarget | null, paused: boolean, now: number): boolean {
  return target?.state === "pending" && (target.breached || (!paused && !!target.dueAt && target.dueAt.getTime() <= now));
}

/** From its next deadline. */
export function slaWords(dueAt: Date | null, breached: boolean, now: Date): string {
  if (!dueAt) return breached ? "Breached" : "Paused";
  const left = dueAt.getTime() - now.getTime();
  if (breached || left <= 0) return `Breached ${span(left)} ago`;
  return `${span(left)} left`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Only what is non-zero, in order of urgency; `null` when there is nothing to say. */
export function daySummary(c: { dueToday: number; overdue: number; overdueMore: boolean; approvals: number; slaBreached: number; slaRisk: number }):
  Array<{ key: "due" | "overdue" | "approvals" | "sla"; text: string }> | null {
  const parts: Array<{ key: "due" | "overdue" | "approvals" | "sla"; text: string }> = [];
  if (c.dueToday) parts.push({ key: "due", text: `${plural(c.dueToday, "item")} due today` });
  if (c.overdue) parts.push({ key: "overdue", text: `${c.overdueMore ? `${c.overdue}+` : c.overdue} overdue` });
  if (c.approvals) parts.push({ key: "approvals", text: `${plural(c.approvals, "decision")} waiting on you` });
  if (c.slaBreached) parts.push({ key: "sla", text: `${plural(c.slaBreached, "SLA")} breached` });
  else if (c.slaRisk) parts.push({ key: "sla", text: `${plural(c.slaRisk, "SLA")} close to breaching` });
  return parts.length ? parts : null;
}
