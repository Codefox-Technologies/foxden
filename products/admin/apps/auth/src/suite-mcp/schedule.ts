/**
 * Pure: every function takes `now`. Three shapes and no cron, because a model writes these: one `runAt`
 * instant, an interval in minutes, or "at HH:MM on these weekdays in this timezone".
 */

import { isTimeZone, zoneWallClock, zoneWallToUtc } from "@codefox/shared/time/zone.ts";

const MIN_INTERVAL_MINUTES = 15;
/** Anything rarer is a `daily` on one weekday or a one-off. */
const MAX_INTERVAL_MINUTES = 30 * 24 * 60;
const MAX_HORIZON_MS = 366 * 24 * 60 * 60_000;
/** Active plus paused. Paused counts because resuming one must never take a person past the cap. */
export const MAX_SCHEDULES_PER_IDENTITY = 50;
/** Stored arguments are a row, not a payload store. */
export const MAX_ARGUMENTS_BYTES = 32 * 1024;
export const MAX_LABEL_CHARS = 120;
/** Enough to see what happened, never the output itself. */
const RESULT_SUMMARY_MAX_CHARS = 500;

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const FULL_DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const DAY_ALIASES: Record<string, number[]> = {
  weekdays: [1, 2, 3, 4, 5],
  weekend: [0, 6],
};

export type Schedule =
  | { kind: "once"; runAt: string }
  | { kind: "interval"; everyMinutes: number }
  /** `days`: 0 = Sunday … 6 = Saturday, sorted, distinct. */
  | { kind: "daily"; at: string; days: number[]; timezone: string };

type ScheduleStatus = "active" | "paused" | "cancelled" | "completed";

/** Never carries the arguments' values. */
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

/** An explicit offset (`Z` or `+01:00`), never a bare local time. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Exactly one of `runAt` and `repeat`. Errors are sentences the model can act on. */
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
    const index = Math.max(DAY_NAMES.findIndex((d) => d === word), FULL_DAYS.indexOf(word));
    if (alias) alias.forEach((d) => set.add(d));
    else if (index >= 0) set.add(index);
    else return fail(`repeat.days: "${String(item).slice(0, 20)}" is not one of monday to sunday, weekdays, weekend.`);
  }
  return { ok: true, value: [...set].sort((a, b) => a - b) };
}

/**
 * Strictly after `now`, or null when it never will again. An interval stays on its own grid from `previous`,
 * and a run missed while Admin was down is caught up **once**, never as a backlog.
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
      const today = new Date(zoneWallClock(schedule.timezone, now));
      // Eight days always holds one of the chosen weekdays after `now`.
      for (let i = 0; i <= 8; i++) {
        const date = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + i));
        if (!schedule.days.includes(date.getUTCDay())) continue;
        // A time the clocks skip lands an hour later, and one they repeat on one of the two: always one run.
        const at = zoneWallToUtc(schedule.timezone, date.getTime() + (hh * 60 + mm) * 60_000);
        if (at > now) return at;
      }
      return null;
    }
  }
}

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

/** Null for anything this code would not have written. */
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
 * Every control-plane refusal means the access is gone, except the daily ceiling and a full shell
 * (`shell_busy`), which clear by themselves. So does a product answering 401 or 403.
 */
export function pausesJob(outcome: "succeeded" | "failed" | "refused", code: string | null): boolean {
  if (outcome === "refused") return !["tool_call_limit_exceeded", "shell_busy", "waits_for_person", "too_many_waiting"].includes(code ?? "");
  return code === "upstream_401" || code === "upstream_403";
}

/**
 * Tools whose answer is another product's content read as the person. A scheduled script that calls one keeps
 * only its outcome: the summary would otherwise copy part of a transcript into Admin's schedule history.
 */
export const CONTENT_TOOLS: ReadonlySet<string> = new Set([
  "growth_get_studio_material",
  "growth_list_studio_material",
  "growth_create_studio_draft",
  "growth_create_studio_post_draft",
  "growth_create_studio_page_draft",
  "growth_create_studio_blog_post_draft",
  "growth_get_studio_draft",
  "growth_list_studio_drafts",
  // A stranger's words, name and handle: Growth's Forget must reach every copy, and could not reach a run's
  // summary here.
  "growth_list_inbox",
  "growth_get_inbox_item",
  "growth_read_item_again",
  "growth_list_mentions",
  "growth_test_watch_terms",
  "growth_list_ideas",
  // The same strangers through the bell: a notice names the author and quotes them.
  "admin_list_my_notifications",
  "growth_list_forgotten_authors",
  // A contact's address, name or own words: an erase in Growth could not reach a copy here.
  "growth_list_contacts",
  "growth_get_contact",
  "growth_export_contacts",
  "growth_list_contact_emails",
  "growth_get_contact_change",
  "growth_get_contact_touches",
  "growth_list_segment_contacts",
  "growth_preview_segment",
  "growth_list_campaign_recipients",
  "growth_list_journey_contacts",
  "growth_list_form_signups",
  "growth_list_guide_requests",
  "growth_list_testimonials",
  "growth_get_testimonial",
  "growth_list_suppressions",
  "growth_get_import",
  // The address and the receiving server's words.
  "growth_list_bounce_reports",
  // Everything kept about one person.
  "growth_find_person_data",
  "growth_export_person_data",
]);

/**
 * Each with why: a stored job keeps its script, beyond the reach of a product's erasure and retention
 * controls.
 */
export const NOT_SCHEDULABLE: ReadonlyMap<string, string> = new Map([
  ["growth_file_mention", "a stored job would retain the submitted text and author. File the link directly."],
  ["growth_find_person_data", "it takes a person's email address, which a stored job would keep. Find them when the request arrives."],
  ["growth_stop_person_data", "it takes a person's email address, which a stored job would keep. Stop it when the request arrives."],
  ["growth_erase_person_data", "it takes a person's email address, which a stored job would keep. Ask for the erase when the request arrives."],
]);

/** Why `tool` may never run on a schedule, or null. */
export const unschedulable = (tool: string): string | null => {
  const why = NOT_SCHEDULABLE.get(tool);
  return why ? `${tool} cannot be scheduled: ${why}` : null;
};

/** The outcome, no content. */
export const CONTENT_WITHHELD_SUMMARY = "Its answer holds another product's content, so only the outcome is kept.";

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
