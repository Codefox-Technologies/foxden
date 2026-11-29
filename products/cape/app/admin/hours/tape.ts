/**
 * The week as a day tape (design pass phase 7), and "open now" read the way the
 * engine reads it (`lib/routing/calendar.ts` `evaluateCalendar`: a dated day,
 * then a holiday or its observance, then the weekly intervals, `[open, close)`
 * in the calendar's zone). Kept free of the database module so the page can
 * import it; `tape.test.ts` holds the two to the same answer.
 */
type Weekly = { day: number; open: string; close: string };
type Hours = { timeZone: string; weekly: Weekly[]; days: { date: string; kind: "open" | "closed"; reason: string | null }[]; holidays: { date: string; observed: string; name: string }[] };

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function dayBlocks(weekly: Weekly[], isoDay: number) {
  return weekly.filter(w => w.day === isoDay && /^\d\d:\d\d$/.test(w.open) && /^\d\d:\d\d$/.test(w.close) && minutesOf(w.open) < minutesOf(w.close))
    .sort((a, b) => minutesOf(a.open) - minutesOf(b.open))
    .map(w => ({ from: minutesOf(w.open) / 1440, to: minutesOf(w.close) / 1440, open: w.open, close: w.close }));
}

export function localNow(at: Date, timeZone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" })
    .formatToParts(at).map(part => [part.type, part.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, isoDay: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday) + 1, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** One local day's open minutes and what decided them. */
function dayPlan(hours: Hours, date: string, isoDay: number) {
  const day = hours.days.find(d => d.date === date);
  if (day?.kind === "closed") return { spans: [] as [number, number][], basis: "declared-closed" as const, detail: day.reason };
  if (day?.kind === "open") return { spans: [[0, 1440]] as [number, number][], basis: "declared-open" as const, detail: day.reason };
  const holiday = hours.holidays.find(h => h.date === date || h.observed === date);
  if (holiday) return { spans: [], basis: "holiday" as const, detail: holiday.name };
  return { spans: dayBlocks(hours.weekly, isoDay).map(b => [Math.round(b.from * 1440), Math.round(b.to * 1440)] as [number, number]), basis: "weekly" as const, detail: null };
}

/**
 * Open or closed at `at`, why, and the next change within a week (`dayOffset`
 * days from today, at local `time`; null if nothing changes in eight days).
 * Seconds are ignored: a 17:00 close reads closed from 17:00:00.
 */
export function hoursNow(hours: Hours, at: Date) {
  let local: ReturnType<typeof localNow>;
  try { local = localNow(at, hours.timeZone); } catch { return null; }
  const today = dayPlan(hours, local.date, local.isoDay);
  const isOpen = (spans: [number, number][], minute: number) => spans.some(([a, b]) => a <= minute && minute < b);
  const open = isOpen(today.spans, local.minutes);
  let change: { time: string; dayOffset: number; isoDay: number } | null = null;
  for (let offset = 0; offset <= 8 && !change; offset++) {
    const isoDay = ((local.isoDay - 1 + offset) % 7) + 1;
    const { spans } = offset === 0 ? today : dayPlan(hours, addDays(local.date, offset), isoDay);
    for (let minute = offset === 0 ? local.minutes + 1 : 0; minute < 1440; minute++) {
      if (isOpen(spans, minute) !== open) { change = { time: `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`, dayOffset: offset, isoDay }; break; }
    }
  }
  return { open, basis: today.basis, detail: today.detail, local, change };
}

const dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** "closes 12:30", "opens tomorrow 08:00", "opens Mon 08:00", "closes at midnight". */
export function closingWords(open: boolean, change: { time: string; dayOffset: number; isoDay: number }) {
  const verb = open ? "closes" : "opens";
  if (change.time === "00:00" && change.dayOffset === 1) return `${verb} at midnight`;
  const day = change.dayOffset === 0 ? "" : change.dayOffset === 1 ? "tomorrow " : `${dayNames[change.isoDay - 1]} `;
  return `${verb} ${day}${change.time}`;
}
