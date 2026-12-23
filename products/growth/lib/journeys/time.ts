import { anniversary, nextWeekly, wallTimeToUtc, zoneDate } from "@/lib/time/zones";
import { WEEKDAYS, type WaitStep } from "./definition";

const HOUR = 3_600_000;
const MINUTE = 60_000;

/**
 * Days and weeks end at the same local time that many days later in the journey's zone, so a clock change never moves
 * the next email an hour on the wall clock. A time the clocks skip moves to the next real minute.
 */
export function waitEnds(step: Pick<WaitStep, "for" | "until">, from: Date, zone: string): Date {
  if (step.for?.unit === "hours") return new Date(from.getTime() + step.for.amount * HOUR);
  if (step.for) {
    const z = zoneDate(from, zone);
    const later = new Date(Date.UTC(z.year, z.month - 1, z.day + step.for.amount * (step.for.unit === "weeks" ? 7 : 1)));
    const time = `${String(z.hour).padStart(2, "0")}:${String(z.minute).padStart(2, "0")}`;
    return new Date(wallTimeToUtc(later.toISOString().slice(0, 10), time, zone).at.getTime() + (from.getTime() % MINUTE));
  }
  if (step.until) {
    const at = step.until.days.map((d) => nextWeekly(from, WEEKDAYS.indexOf(d) + 1, step.until!.time, zone).getTime());
    return new Date(Math.min(...at));
  }
  return from;
}

/** The local day ("YYYY-MM-DD") an instant falls on in a zone. */
export function localDay(at: Date, zone: string): string {
  const z = zoneDate(at, zone);
  return `${z.year}-${String(z.month).padStart(2, "0")}-${String(z.day).padStart(2, "0")}`;
}

export const localTime = (day: string, time: string, zone: string): Date => wallTimeToUtc(day, time, zone).at;

export function daysBetween(through: string, today: string, max: number): string[] {
  const out: string[] = [];
  const start = new Date(`${through}T00:00:00Z`).getTime();
  const end = new Date(`${today}T00:00:00Z`).getTime();
  for (let t = start + 86_400_000; t <= end; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out.slice(-max);
}
