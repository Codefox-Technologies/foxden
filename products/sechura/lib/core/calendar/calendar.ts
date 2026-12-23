import { sql } from "drizzle-orm";
import { ENTITY_KEY_RE } from "@/lib/config/keys";
import { z } from "zod/v3";
import { addBusinessMs, allHours, validateCalendar, type BusinessCalendar, type WorkingInterval } from "@codefox/shared/calendar/business-time.ts";
import type { Actor } from "@/lib/access/actor";
import { requireCapability } from "@/lib/access/capabilities";
import { one, rows, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { DomainError, notFound } from "../errors";
import type { Id } from "../types";
import { isRegion, regionHolidays, REGION_CODES } from "./holidays";

/**
 * Every edit is a new immutable version; a clock pins the version it started with. Region holidays are
 * materialised into `holiday` rows when the version is written, so a later change to ./holidays.ts never
 * moves an existing clock's deadline. Writing one needs `config.approve`.
 */
export const HOLIDAY_YEARS = { first: 2000, last: 2099 } as const;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const toMinutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** `{ mon: [["09:00","17:30"]], … }`; a missing weekday is not worked. */
const WeekInput = z.object(
  Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, z.array(z.tuple([z.string().regex(HHMM), z.string().regex(HHMM)])).max(6).optional()])),
).strict();

export const CalendarInput = z.object({
  timezone: z.string().min(1).max(64),
  week: WeekInput,
  regions: z.array(z.string()).max(10).default([]),
  customDays: z.array(z.object({ date: z.string().regex(DATE), name: z.string().trim().min(1).max(120) }).strict()).max(500).default([]),
  excludedDays: z.array(z.string().regex(DATE)).max(500).default([]),
}).strict();
export type CalendarInputT = z.input<typeof CalendarInput>;

const invalid = (message: string, details?: Record<string, unknown>) => new DomainError("validation", message, details);

function parseInput(input: unknown): { tz: string; week: WorkingInterval[][]; regions: string[]; custom: Array<{ date: string; name: string }>; excluded: string[] } {
  const r = CalendarInput.safeParse(input);
  if (!r.success) throw invalid("That calendar isn't valid.", { issues: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
  const v = r.data;
  const week = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) =>
    ((v.week as Record<string, Array<[string, string]> | undefined>)[d] ?? []).map(([s, e]) => ({ start: toMinutes(s), end: toMinutes(e) })));
  try {
    validateCalendar({ zone: v.timezone, week });
  } catch {
    throw invalid("Working hours must be ascending, non-overlapping ranges, and the timezone a real one.");
  }
  if (week.every((d) => d.length === 0)) throw invalid("A calendar needs some working hours.");
  for (const code of v.regions) if (!isRegion(code)) throw invalid(`Unknown holiday region ${code}.`, { regions: REGION_CODES });
  for (const d of [...v.customDays.map((c) => c.date), ...v.excludedDays]) if (Number.isNaN(Date.parse(`${d}T00:00:00Z`))) throw invalid(`${d} isn't a date.`);
  return { tz: v.timezone, week, regions: [...new Set(v.regions)].sort(), custom: v.customDays, excluded: [...new Set(v.excludedDays)].sort() };
}

async function writeVersion(tx: Tx, actor: Actor, calendarId: Id, version: number, input: ReturnType<typeof parseInput>): Promise<Id> {
  const id = newId();
  await tx.execute(sql`
    INSERT INTO business_calendar_version (id, calendar_id, version, timezone, week, regions, first_year, last_year, excluded_days, created_by)
    VALUES (${id}, ${calendarId}, ${version}, ${input.tz}, ${JSON.stringify(input.week)}::jsonb, ${`{${input.regions.join(",")}}`}::text[],
            ${HOLIDAY_YEARS.first}, ${HOLIDAY_YEARS.last}, ${`{${input.excluded.join(",")}}`}::date[], ${actor.principal.id})`);
  const days: Array<{ d: string; s: string; n: string }> = [];
  for (const code of input.regions) {
    for (let y = HOLIDAY_YEARS.first; y <= HOLIDAY_YEARS.last; y++) {
      for (const h of regionHolidays(code, y)) days.push({ d: h.date, s: `region:${code}`, n: h.name });
    }
  }
  for (const c of input.custom) days.push({ d: c.date, s: "custom", n: c.name });
  if (days.length) {
    await tx.execute(sql`
      INSERT INTO holiday (calendar_version_id, day, source, name)
      SELECT ${id}, t.d, t.s, t.n FROM jsonb_to_recordset(${JSON.stringify(days)}::jsonb) AS t(d date, s text, n text)
      ON CONFLICT DO NOTHING`);
  }
  return id;
}

export interface CalendarRef { id: Id; key: string; name: string; version: number; versionId: Id; isDefault: boolean }

export async function createCalendar(tx: Tx, actor: Actor, input: { key: string; name: string; isDefault?: boolean } & CalendarInputT): Promise<CalendarRef> {
  requireCapability(actor, "config.approve");
  if (!ENTITY_KEY_RE.test(input.key)) throw invalid("Keys are lower-case letters, digits and underscores.", { field: "key" });
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 120) throw invalid("A calendar needs a name.", { field: "name" });
  const { key, name: _n, isDefault, ...rest } = input;
  const parsed = parseInput(rest);
  const ws = actor.principal.workspaceId;
  const id = newId();
  if (isDefault) await tx.execute(sql`UPDATE business_calendar SET is_default = false WHERE workspace_id = ${ws} AND is_default`);
  const ins = await one<{ id: Id }>(tx, sql`
    INSERT INTO business_calendar (id, workspace_id, key, name, current_version, is_default, created_by)
    VALUES (${id}, ${ws}, ${key}, ${name}, 1, ${!!isDefault}, ${actor.principal.id})
    ON CONFLICT (workspace_id, key) DO NOTHING RETURNING id`);
  if (!ins) throw invalid("A calendar with that key already exists.", { field: "key" });
  const versionId = await writeVersion(tx, actor, id, 1, parsed);
  if (isDefault) await calendarChanged(tx, ws, id, true, versionId);
  return { id, key, name, version: 1, versionId, isDefault: !!isDefault };
}

/** Existing clocks keep the version they started with. */
export async function reviseCalendar(tx: Tx, actor: Actor, input: { calendarId: Id } & CalendarInputT): Promise<CalendarRef> {
  requireCapability(actor, "config.approve");
  const { calendarId, ...rest } = input;
  const parsed = parseInput(rest);
  const cal = await one<{ id: Id; key: string; name: string; current_version: number; is_default: boolean }>(tx, sql`
    SELECT id, key, name, current_version, is_default FROM business_calendar
    WHERE id = ${calendarId} AND workspace_id = ${actor.principal.workspaceId} AND archived_at IS NULL FOR UPDATE`);
  if (!cal) throw notFound("calendar");
  // Past every version, not the current one: a portable import adds history versions above it.
  const version = (await one<{ v: number }>(tx, sql`SELECT max(version)::int + 1 AS v FROM business_calendar_version WHERE calendar_id = ${cal.id}`))!.v;
  const versionId = await writeVersion(tx, actor, cal.id, version, parsed);
  await tx.execute(sql`UPDATE business_calendar SET current_version = ${version} WHERE id = ${cal.id}`);
  await calendarChanged(tx, actor.principal.workspaceId, cal.id, cal.is_default, versionId);
  return { id: cal.id, key: cal.key, name: cal.name, version, versionId, isDefault: cal.is_default };
}

/** The given calendar's current version, else the workspace default's, else null (round the clock). */
export async function currentCalendarVersionId(tx: Tx, workspaceId: Id, calendarId: Id | null): Promise<Id | null> {
  const r = await one<{ id: Id }>(tx, calendarId
    ? sql`SELECT v.id FROM business_calendar c JOIN business_calendar_version v ON v.calendar_id = c.id AND v.version = c.current_version
          WHERE c.id = ${calendarId} AND c.workspace_id = ${workspaceId}`
    : sql`SELECT v.id FROM business_calendar c JOIN business_calendar_version v ON v.calendar_id = c.id AND v.version = c.current_version
          WHERE c.workspace_id = ${workspaceId} AND c.is_default AND c.archived_at IS NULL`);
  return r?.id ?? null;
}

/** Versions are immutable, so a loaded calendar is cached for the process's life. */
const cache = new Map<Id, BusinessCalendar>();
export const ROUND_THE_CLOCK: BusinessCalendar = allHours("UTC");

/** null: round the clock. */
export async function loadCalendarVersion(tx: Tx, versionId: Id | null): Promise<BusinessCalendar> {
  if (!versionId) return ROUND_THE_CLOCK;
  const hit = cache.get(versionId);
  if (hit) return hit;
  const v = await one<{ timezone: string; week: WorkingInterval[][]; excluded_days: string[] | string }>(tx, sql`
    SELECT timezone, week, excluded_days::text[] AS excluded_days FROM business_calendar_version WHERE id = ${versionId}`);
  if (!v) throw notFound("calendar");
  const excluded = new Set(Array.isArray(v.excluded_days) ? v.excluded_days : []);
  const days = await rows<{ day: string }>(tx, sql`SELECT DISTINCT day::text AS day FROM holiday WHERE calendar_version_id = ${versionId}`);
  const holidays = new Set(days.map((d) => d.day).filter((d) => !excluded.has(d)));
  const cal: BusinessCalendar = { zone: v.timezone, week: v.week, isHoliday: (d) => holidays.has(d) };
  cache.set(versionId, cal);
  return cal;
}

/** The same bounded walk the clock uses. */
export async function checkTargetRange(tx: Tx, versionId: Id | null, minutes: number): Promise<void> {
  if (!minutes || !versionId) return;
  const cal = await loadCalendarVersion(tx, versionId);
  try {
    addBusinessMs(cal, new Date(), minutes * 60_000);
  } catch {
    throw invalid("This calendar has too few working hours for the SLA target. Shorten the target or extend the working hours.", { field: "target" });
  }
}

export async function calendarChanged(tx: Tx, ws: Id, id: Id | null, isDefault: boolean, version: Id | null): Promise<void> {
  const row = await one<{ minutes: number | null }>(tx, sql`
    SELECT max((target->>'minutes')::int) AS minutes
    FROM sla_policy p JOIN sla_policy_version v ON v.policy_id = p.id AND v.version = p.current_version
    CROSS JOIN LATERAL (VALUES (v.definition->'response'->'target'), (v.definition->'resolution'->'target')) AS targets(target)
    WHERE p.workspace_id = ${ws} AND p.archived_at IS NULL AND target->>'clock' = 'business'
      AND (v.calendar_id = ${id} OR (${isDefault} AND v.calendar_id IS NULL))
      AND (NOT v.calendar_pinned OR NOT (v.definition->'match' ? 'boardIds') OR EXISTS (
        SELECT 1 FROM board b WHERE b.visibility <> 'private' AND v.definition->'match'->'boardIds' ? b.id::text))`);
  await checkTargetRange(tx, version, row?.minutes ?? 0);
  const { refreshLeads } = await import("../recurrence/rules");
  await refreshLeads(tx, ws, id, isDefault);
}
