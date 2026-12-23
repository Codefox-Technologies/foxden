import { zonedParts, type CallbackRow } from "@/lib/outbound/callbacks";

export function zoneName(zone: string, at = new Date()): string {
  const name = (locale: string) => new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: "short" }).formatToParts(at).find(p => p.type === "timeZoneName")?.value;
  for (const locale of ["en-ZA", "en-GB", "en-US"]) { const found = name(locale); if (found && !/^(GMT|UTC)[+−-]/.test(found)) return found; }
  return name("en-ZA") ?? zone;
}
const DAY_MS = 86_400_000;
/** The day in the callee's own zone. */
function dayWord(at: Date, zone: string, now: Date): string {
  const day = zonedParts(at, zone).date, today = zonedParts(now, zone).date, tomorrow = zonedParts(new Date(now.getTime() + DAY_MS), zone).date;
  if (day === today) return "Today";
  if (day === tomorrow) return "Tomorrow";
  return at.toLocaleDateString("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short" });
}
export function dueOffset(dueAt: string, now: number): string {
  const delta = Date.parse(dueAt) - now, late = delta < 0;
  const minutes = Math.floor(Math.abs(delta) / 60_000), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
  const span = days ? `${days}d ${String(hours % 24).padStart(2, "0")}h` : hours ? `${hours}h ${String(minutes % 60).padStart(2, "0")}m` : `${minutes}m`;
  if (minutes < 1) return "now";
  return late ? `${span} late` : `in ${span}`;
}
/** The callee's own time, as it was booked. */
export function dueWords(row: Pick<CallbackRow, "dueAt" | "zone">, now = new Date()): string {
  const at = new Date(row.dueAt);
  return `${dayWord(at, row.zone, now)} ${zonedParts(at, row.zone).time} ${zoneName(row.zone, at)}`;
}
