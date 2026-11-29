import { zonedParts, type CallbackRow } from "@/lib/outbound/callbacks";

/** Plan 03 P5: a callback's due time in words, for the console's Callbacks tab, the Team page and the wrap-up's picker. */

/** A zone's short name at an instant: "SAST" (en-ZA's names, as Today and caller history use), "BST" / "GST" where
 * British or American English has one, else "GMT+2". */
export function zoneName(zone: string, at = new Date()): string {
  const name = (locale: string) => new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: "short" }).formatToParts(at).find(p => p.type === "timeZoneName")?.value;
  for (const locale of ["en-ZA", "en-GB", "en-US"]) { const found = name(locale); if (found && !/^(GMT|UTC)[+−-]/.test(found)) return found; }
  return name("en-ZA") ?? zone;
}
const DAY_MS = 86_400_000;
/** The day a callback falls on, in the callee's own zone: "Today", "Tomorrow", or "Wed 14 Oct". */
function dayWord(at: Date, zone: string, now: Date): string {
  const day = zonedParts(at, zone).date, today = zonedParts(now, zone).date, tomorrow = zonedParts(new Date(now.getTime() + DAY_MS), zone).date;
  if (day === today) return "Today";
  if (day === tomorrow) return "Tomorrow";
  return at.toLocaleDateString("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short" });
}
/** How far the due time is from now, in mono: "in 12m", "in 3h 05m", "in 2d 04h", "now", "4m late". */
export function dueOffset(dueAt: string, now: number): string {
  const delta = Date.parse(dueAt) - now, late = delta < 0;
  const minutes = Math.floor(Math.abs(delta) / 60_000), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
  const span = days ? `${days}d ${String(hours % 24).padStart(2, "0")}h` : hours ? `${hours}h ${String(minutes % 60).padStart(2, "0")}m` : `${minutes}m`;
  if (minutes < 1) return "now";
  return late ? `${span} late` : `in ${span}`;
}
/** A row's due time in words: "Today 15:00 SAST" — the callee's own time, as it was booked. */
export function dueWords(row: Pick<CallbackRow, "dueAt" | "zone">, now = new Date()): string {
  const at = new Date(row.dueAt);
  return `${dayWord(at, row.zone, now)} ${zonedParts(at, row.zone).time} ${zoneName(row.zone, at)}`;
}
