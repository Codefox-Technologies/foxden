import type { SendWindow, Weekday } from "../definition";

/**
 * Read in the person's zone. A country with several zones and an unknown region use the sequence's zone. Pure: no
 * clock but the one passed in.
 */

export { zoneFor } from "../regions";

const WEEKDAYS: readonly Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

interface Local {
  y: number;
  m: number;
  d: number;
  minutes: number;
  weekday: Weekday;
}

function localOf(at: Date, zone: string): Local {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "0";
  const weekday = get("weekday").toLowerCase().slice(0, 3) as Weekday;
  return { y: Number(get("year")), m: Number(get("month")), d: Number(get("day")), minutes: Number(get("hour")) * 60 + Number(get("minute")), weekday };
}

const hm = (s: string): number => {
  const [h, m] = s.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** The zone's offset is read twice, so a clock change is right. */
function instantOf(y: number, m: number, d: number, minutes: number, zone: string): Date {
  const wall = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  let guess = wall;
  for (let i = 0; i < 2; i++) {
    const seen = localOf(new Date(guess), zone);
    const seenWall = Date.UTC(seen.y, seen.m - 1, seen.d, Math.floor(seen.minutes / 60), seen.minutes % 60);
    guess += wall - seenWall;
  }
  return new Date(guess);
}

export function inWindow(at: Date, window: SendWindow, zone: string): boolean {
  const local = localOf(at, zone);
  return window.days.includes(local.weekday) && local.minutes >= hm(window.from) && local.minutes < hm(window.to);
}

/** `at` itself when inside the window. */
export function nextOpening(at: Date, window: SendWindow, zone: string): Date {
  if (inWindow(at, window, zone)) return at;
  const local = localOf(at, zone);
  for (let i = 0; i <= 14; i++) {
    const day = new Date(Date.UTC(local.y, local.m - 1, local.d + i));
    const weekday = WEEKDAYS[day.getUTCDay()]!;
    if (!window.days.includes(weekday)) continue;
    const opens = instantOf(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hm(window.from), zone);
    if (opens.getTime() > at.getTime()) return opens;
  }
  return new Date(at.getTime() + 14 * 86_400_000);
}

/** Monday to Friday, in `zone`, at the same wall time; 0 is `from` itself. */
export function addBusinessDays(from: Date, days: number, zone: string): Date {
  if (days <= 0) return from;
  const local = localOf(from, zone);
  let left = days;
  let i = 0;
  let day = new Date(Date.UTC(local.y, local.m - 1, local.d));
  while (left > 0) {
    i++;
    day = new Date(Date.UTC(local.y, local.m - 1, local.d + i));
    const wd = day.getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return instantOf(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), local.minutes, zone);
}

/** Fixed by the last send's step row id, so a retry of the tick reads the same gap. */
export function gapAfter(stepRowId: string, minSeconds: number, maxSeconds: number): number {
  let h = 0;
  for (const ch of stepRowId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const span = Math.max(0, maxSeconds - minSeconds);
  return (minSeconds + (span ? h % (span + 1) : 0)) * 1000;
}
