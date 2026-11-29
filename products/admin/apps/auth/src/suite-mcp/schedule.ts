/**
 * Scheduled gateway calls, the pure half: what a schedule is, how its next run
 * is computed, and what a scheduled run's outcome means for the job. No db, no
 * env, no clock of its own: every function takes `now`.
 *
 * **Three shapes, no cron.** A model writes these, so the format is the one it
 * cannot get subtly wrong: a single `runAt` instant, an interval in minutes, or
 * "at HH:MM on these weekdays in this timezone". That covers "every weekday at
 * 9" and "every hour" without a cron parser to trust, and every value is
 * checked against a short list rather than parsed.
 */

/** A minute of jitter is fine; a schedule tighter than this is a poll loop wearing a schedule. */
export const MIN_INTERVAL_MINUTES = 15;
/** Thirty days; anything rarer is a `daily` on one weekday or a one-off. */
export const MAX_INTERVAL_MINUTES = 30 * 24 * 60;
/** A one-off further out than a year is more likely a typo'd year than a plan. */
export const MAX_HORIZON_MS = 366 * 24 * 60 * 60_000;
/**
 * Active plus paused jobs one identity may hold. Paused counts because resuming
 * one must never take a person past the cap; cancelled and completed do not.
 */
export const MAX_SCHEDULES_PER_IDENTITY = 50;
/** Stored arguments are a row, not a payload store; the gateway's own body cap is 1 MB. */
export const MAX_ARGUMENTS_BYTES = 32 * 1024;
export const MAX_LABEL_CHARS = 120;
/** What a run keeps of the result: enough to see what happened, never the output itself. */
export const RESULT_SUMMARY_MAX_CHARS = 500;

export const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
type DayName = (typeof DAY_NAMES)[number];
const DAY_ALIASES: Record<string, number[]> = {
  weekdays: [1, 2, 3, 4, 5],
  weekend: [0, 6],
};

export type Schedule =
  | { kind: "once"; runAt: string }
  | { kind: "interval"; everyMinutes: number }
  /** `days`: 0 = Sunday … 6 = Saturday, sorted, distinct. */
  | { kind: "daily"; at: string; days: number[]; timezone: string };

export type ScheduleStatus = "active" | "paused" | "cancelled" | "completed";

/** One job as its owner (or the console) sees it. Never carries the arguments' values. */
export interface ScheduledJobView {
  id: string;
  tool: string;
  label: string | null;
  schedule: string;
  status: ScheduleStatus;
  nextRunAt: string | null;
  pausedReason: string | null;
  runCount: number;
  lastRunAt: string | null;
  lastOutcome: "succeeded" | "failed" | "refused" | null;
  lastErrorCode: string | null;
  lastSummary: string | null;
  createdAt: string;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });

/** An instant with an explicit offset: `2026-10-28T09:00:00Z` or `…+01:00`, never a bare local time. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * The tool input's `runAt` / `repeat` pair, to a stored schedule. Exactly one
 * of the two. Errors are sentences the model reads and can act on.
 */
export function parseSchedule(input: { runAt?: unknown; repeat?: unknown }, now: number): Parsed<Schedule> {
  const hasRunAt = input.runAt !== undefined && input.runAt !== null;
  const hasRepeat = input.repeat !== undefined && input.repeat !== null;
  if (hasRunAt === hasRepeat) {
    return fail("Give exactly one of runAt (run once) or repeat (run on a schedule).");
  }
  if (hasRunAt) {
    if (typeof input.runAt !== "string" || !INSTANT.test(input.runAt)) {
      return fail('runAt must be an ISO 8601 instant with its offset, e.g. "2026-10-28T09:00:00Z" or "2026-10-28T09:00:00+01:00".');
    }
    const at = Date.parse(input.runAt);
    if (!Number.isFinite(at)) return fail("runAt is not a real date.");
    if (at <= now) return fail("runAt is in the past; give a time from now on.");
    if (at - now > MAX_HORIZON_MS) return fail("runAt is more than a year away.");
    return { ok: true, value: { kind: "once", runAt: new Date(at).toISOString() } };
  }

  const repeat = input.repeat;
  if (typeof repeat !== "object" || repeat === null || Array.isArray(repeat)) {
    return fail("repeat must be an object: { everyMinutes } or { at, days, timezone }.");
  }
  const r = repeat as Record<string, unknown>;
  if (r.everyMinutes !== undefined) {
    if (r.at !== undefined || r.days !== undefined || r.timezone !== undefined) {
      return fail("repeat takes either everyMinutes, or at with days and timezone, not both.");
    }
    const n = r.everyMinutes;
    if (typeof n !== "number" || !Number.isInteger(n)) return fail("repeat.everyMinutes must be a whole number.");
    if (n < MIN_INTERVAL_MINUTES) return fail(`repeat.everyMinutes must be at least ${MIN_INTERVAL_MINUTES}.`);
    if (n > MAX_INTERVAL_MINUTES) return fail(`repeat.everyMinutes must be at most ${MAX_INTERVAL_MINUTES} (30 days).`);
    return { ok: true, value: { kind: "interval", everyMinutes: n } };
  }
  if (typeof r.at !== "string" || !CLOCK.test(r.at)) {
    return fail('repeat.at must be a 24-hour time "HH:MM", e.g. "09:00" (or give repeat.everyMinutes instead).');
  }
  const timezone = r.timezone === undefined ? "UTC" : r.timezone;
  if (typeof timezone !== "string" || !isTimeZone(timezone)) {
    return fail('repeat.timezone must be an IANA timezone name, e.g. "Europe/London" or "UTC".');
  }
  const days = parseDays(r.days);
  if (!days.ok) return days;
  return { ok: true, value: { kind: "daily", at: r.at, days: days.value, timezone } };
}

function parseDays(raw: unknown): Parsed<number[]> {
  if (raw === undefined) return { ok: true, value: [0, 1, 2, 3, 4, 5, 6] };
  if (!Array.isArray(raw) || raw.length === 0) {
    return fail('repeat.days must be a non-empty list such as ["weekdays"] or ["mon", "wed"].');
  }
  const set = new Set<number>();
  for (const item of raw) {
    const word = typeof item === "string" ? item.toLowerCase() : "";
    const alias = DAY_ALIASES[word];
    const index = DAY_NAMES.indexOf(word as DayName);
    if (alias) alias.forEach((d) => set.add(d));
    else if (index >= 0) set.add(index);
    else return fail(`repeat.days: "${String(item).slice(0, 20)}" is not one of ${DAY_NAMES.join(", ")}, weekdays, weekend.`);
  }
  return { ok: true, value: [...set].sort((a, b) => a - b) };
}

/** Wall-clock parts of an instant in `tz`. */
function wallParts(utcMs: number, tz: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { y: get("year"), mo: get("month"), d: get("day"), h: get("hour"), mi: get("minute"), s: get("second") };
}

/** `tz`'s offset from UTC at that instant, in ms (positive east of Greenwich). */
function offsetMs(utcMs: number, tz: string): number {
  const p = wallParts(utcMs, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(utcMs / 1000) * 1000;
}

/**
 * The instant a wall-clock time in `tz` names. A time the clocks skip (02:30
 * on a spring-forward night) lands an hour later; a time they repeat (01:30 on
 * a fall-back night) lands on one of the two. Either way it is one run, near
 * the time asked for, and never a skipped day.
 */
export function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let utc = wall - offsetMs(wall, tz);
  const second = offsetMs(utc, tz);
  if (second !== wall - utc) utc = wall - second;
  return utc;
}

/**
 * When a job runs next, strictly after `now`, or null when it never will again.
 *
 * `previous` is the run time the job was last due at (its `next_run_at` when it
 * was claimed). An interval stays on its own grid from there, and a run missed
 * while Admin was down is caught up **once**: whatever the gap, the next time
 * is the first grid point after `now`, never a backlog.
 */
export function nextRunAt(schedule: Schedule, now: number, previous: number | null): number | null {
  switch (schedule.kind) {
    case "once":
      return previous === null ? Date.parse(schedule.runAt) : null;
    case "interval": {
      const step = schedule.everyMinutes * 60_000;
      if (previous === null) return now + step;
      if (previous > now) return previous;
      return previous + (Math.floor((now - previous) / step) + 1) * step;
    }
    case "daily": {
      const [hh, mm] = schedule.at.split(":").map(Number) as [number, number];
      const today = wallParts(now, schedule.timezone);
      // Eight days always holds one of the chosen weekdays after `now`.
      for (let i = 0; i <= 8; i++) {
        const date = new Date(Date.UTC(today.y, today.mo - 1, today.d + i));
        if (!schedule.days.includes(date.getUTCDay())) continue;
        const at = zonedToUtc(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hh, mm, schedule.timezone);
        if (at > now) return at;
      }
      return null;
    }
  }
}

/** The schedule in words, for a list a person reads. */
export function describeSchedule(schedule: Schedule): string {
  switch (schedule.kind) {
    case "once":
      return `once at ${schedule.runAt}`;
    case "interval":
      return `every ${schedule.everyMinutes} minutes`;
    case "daily": {
      const days = schedule.days.join(",");
      const which =
        days === "0,1,2,3,4,5,6" ? "every day" : days === "1,2,3,4,5" ? "weekdays" : days === "0,6" ? "weekends" : schedule.days.map((d) => DAY_NAMES[d]).join(", ");
      return `${which} at ${schedule.at} (${schedule.timezone})`;
    }
  }
}

/** A stored schedule read back from jsonb; null for anything this code would not have written. */
export function readSchedule(raw: unknown): Schedule | null {
  if (typeof raw !== "object" || raw === null) return null;
  const s = raw as Record<string, unknown>;
  if (s.kind === "once" && typeof s.runAt === "string" && Number.isFinite(Date.parse(s.runAt))) {
    return { kind: "once", runAt: s.runAt };
  }
  if (s.kind === "interval" && typeof s.everyMinutes === "number" && s.everyMinutes >= MIN_INTERVAL_MINUTES) {
    return { kind: "interval", everyMinutes: s.everyMinutes };
  }
  if (
    s.kind === "daily" &&
    typeof s.at === "string" &&
    CLOCK.test(s.at) &&
    Array.isArray(s.days) &&
    s.days.length > 0 &&
    s.days.every((d) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6) &&
    typeof s.timezone === "string" &&
    isTimeZone(s.timezone)
  ) {
    return { kind: "daily", at: s.at, days: s.days as number[], timezone: s.timezone };
  }
  return null;
}

/**
 * Whether a refusal or failure in a scheduled run means the person's access is
 * gone, so the job pauses rather than failing again at every run. Every
 * control-plane refusal does (a revoked grant, a suspended person or org, an
 * unlinked account, a parked key, a disabled tool), except the daily ceiling,
 * which clears by itself. So does a product answering 401/403 to the call made
 * on their behalf: that is the product saying the same thing.
 */
export function pausesJob(outcome: "succeeded" | "failed" | "refused", code: string | null): boolean {
  if (outcome === "refused") return code !== "tool_call_limit_exceeded";
  return code === "upstream_401" || code === "upstream_403";
}

/** A tool result reduced to at most `RESULT_SUMMARY_MAX_CHARS` of its text. */
export function summarizeResult(result: unknown): string | null {
  if (result === null || result === undefined) return null;
  let text = "";
  const content = (result as { content?: unknown }).content;
  if (Array.isArray(content)) {
    text = content
      .map((c) => (c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : ""))
      .filter(Boolean)
      .join("\n");
  }
  if (!text) {
    try {
      text = JSON.stringify(result) ?? "";
    } catch {
      return null;
    }
  }
  text = text.trim();
  if (!text) return null;
  return text.length > RESULT_SUMMARY_MAX_CHARS ? `${text.slice(0, RESULT_SUMMARY_MAX_CHARS - 1)}…` : text;
}
