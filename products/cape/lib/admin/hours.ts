import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod/v3";
import { db, type DbOrTx } from "@/lib/db/client";
import { calendarDays, calendars, publicHolidays, type WeeklyInterval } from "@/lib/db/schema/calendar";
import { newId } from "@/lib/ids";
import { localParts } from "@/lib/routing/calendar";
import { holidaySetInfo } from "@/lib/routing/holiday-sets";
import { logAccess } from "./access-log";
import { PHONE } from "@/lib/place-names";

/**
 * A tenant with no calendar is always open to callers, but its outbound calls are refused (`no_line_hours`). Dated
 * days of the `hours` kind have no editor, and are left out of the list rather than misreported.
 */
/**
 * The zone a tenant's "today" is read in before it has a calendar. UTC: a guess at a country would be wrong for most
 * installs.
 */
export const FALLBACK_TIME_ZONE = "UTC";
const ALWAYS_OPEN: WeeklyInterval[] = [1, 2, 3, 4, 5, 6, 7].map(day => ({ day, open: "00:00", close: "24:00" }));

export interface AdminDay { id: string; date: string; kind: "open" | "closed"; reason: string | null }
interface HolidaySetChoice { id: string; name: string; from: string; until: string }
export interface AdminHours {
  timeZone: string; weekly: WeeklyInterval[]; days: AdminDay[];
  holidays: Array<{ date: string; observed: string; name: string }>;
  /** 0080: the public-holiday set this calendar closes on, or null for none (a calendar-less tenant: none). */
  holidaySet: string | null;
  holidaySets: HolidaySetChoice[];
  /** False while the tenant has no calendar: callers are answered at any time, outbound is refused (`no_line_hours`). */
  set: boolean;
}

const hhmm = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const minutes = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
const TIME = "Use a time like 09:00, or 24:00 for the end of the day.";
export const HOURS_WORDS = {
  timeZone: `${PHONE} doesn’t know that time zone. Use a name like Europe/London, America/New_York or Africa/Johannesburg.`,
  holidaySet: `${PHONE} doesn’t have that public-holiday list. Choose one from the list.`,
} as const;
const interval = z.object({ day: z.number().int().min(1).max(7), open: z.string().regex(hhmm, TIME), close: z.string().regex(hhmm, TIME) }).strict()
  .refine(i => minutes(i.open) < minutes(i.close), { message: "Closes before it opens: the closing time must be after the opening time.", path: ["close"] });
// The messages are shown under the field the path names (`weekly.N.open`).
const weekly = z.array(interval).max(28, "A week holds at most 28 intervals.").superRefine((list, ctx) => {
  list.forEach((a, i) => list.forEach((b, j) => {
    if (j > i && a.day === b.day && minutes(a.open) < minutes(b.close) && minutes(b.open) < minutes(a.close))
      ctx.addIssue({ code: "custom", message: "Overlaps another interval on the same day.", path: [j, "open"] });
  }));
});
const timeZone = z.string().min(1, "Enter a time zone.").max(64, HOURS_WORDS.timeZone).refine(tz => { try { new Intl.DateTimeFormat("en-GB", { timeZone: tz }); return true; } catch { return false; } }, HOURS_WORDS.timeZone);
/** `holidaySet`: a set id `public_holidays` holds (checked against the table by the route), or null for none. */
export const hoursPut = z.object({ timeZone: timeZone.optional(), weekly: weekly.optional(),
  holidaySet: z.string().regex(/^[a-z0-9_-]{1,32}$/, HOURS_WORDS.holidaySet).nullable().optional() }).strict();

// A string that is not a date at all reaches the refine too (zod runs it after a failed regex): it is refused, not thrown.
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.")
  .refine(d => { const at = Date.parse(`${d}T00:00:00Z`); return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === d; }, "Not a real date.");
export const dayPost = z.object({ date: isoDate, kind: z.enum(["open", "closed"], { errorMap: () => ({ message: "Choose Open or Closed." }) }),
  reason: z.string().trim().max(200, "Keep the reason to 200 characters or fewer.").nullable().optional() }).strict();

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const isoDay = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

export async function holidayPreview(q: DbOrTx, holidaySet: string | null, holidayRule: string, zone: string, at = new Date()) {
  if (!holidaySet) return [];
  const today = localParts(at, zone).date;
  const end = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;
  const rows = await q.select().from(publicHolidays).where(and(eq(publicHolidays.holidaySet, holidaySet),
    gte(publicHolidays.date, today), lt(publicHolidays.date, end))).orderBy(asc(publicHolidays.date));
  return rows.map(h => ({ date: h.date, observed: holidayRule === "sunday-to-monday" && isoDay(h.date) === 7 ? addDays(h.date, 1) : h.date, name: h.name }));
}

async function holidaySets(q: DbOrTx = db): Promise<HolidaySetChoice[]> {
  const rows = await q.select({ id: publicHolidays.holidaySet, from: sql<string>`min(${publicHolidays.date})::text`, until: sql<string>`max(${publicHolidays.date})::text` })
    .from(publicHolidays).groupBy(publicHolidays.holidaySet);
  return rows.map(r => ({ id: r.id, name: holidaySetInfo(r.id).name, from: r.from, until: r.until })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function readHours(tenantId: string, q: DbOrTx = db): Promise<AdminHours> {
  const [cal] = await q.select().from(calendars).where(eq(calendars.tenantId, tenantId));
  const sets = await holidaySets(q);
  if (!cal) return { timeZone: FALLBACK_TIME_ZONE, weekly: ALWAYS_OPEN, days: [], holidays: [], holidaySet: null, holidaySets: sets, set: false };
  const days = await q.select().from(calendarDays).where(and(eq(calendarDays.calendarId, cal.id), inArray(calendarDays.kind, ["open", "closed"])))
    .orderBy(asc(calendarDays.date));
  return { timeZone: cal.timeZone, weekly: [...cal.weekly].sort((a, b) => a.day - b.day || minutes(a.open) - minutes(b.open)),
    days: days.map(d => ({ id: d.id, date: d.date, kind: d.kind as "open" | "closed", reason: d.reason })),
    holidays: await holidayPreview(q, cal.holidaySet, cal.holidayRule, cal.timeZone), holidaySet: cal.holidaySet, holidaySets: sets, set: true };
}

/** A calendar made by a first save. Never by a dated override: that would open the line (and outbound) around the clock. */
async function ensureCalendar(tx: DbOrTx, tenantId: string) {
  const [cal] = await tx.select().from(calendars).where(eq(calendars.tenantId, tenantId)).for("update");
  if (cal) return cal;
  const [created] = await tx.insert(calendars).values({ id: newId("cal"), tenantId, name: "Business hours", timeZone: FALLBACK_TIME_ZONE,
    weekly: ALWAYS_OPEN, holidaySet: null, holidayRule: "none" }).returning();
  return created;
}

export async function knownHolidaySet(id: string | null | undefined, q: DbOrTx = db): Promise<boolean> {
  if (id === null || id === undefined) return true;
  return (await q.select({ id: publicHolidays.holidaySet }).from(publicHolidays).where(eq(publicHolidays.holidaySet, id)).limit(1)).length === 1;
}

export async function putHours(actor: { userId: string; req: Request }, tenantId: string, body: z.infer<typeof hoursPut>): Promise<AdminHours> {
  return db.transaction(async tx => {
    const cal = await ensureCalendar(tx, tenantId);
    const holidays = body.holidaySet === undefined ? {}
      : { holidaySet: body.holidaySet, holidayRule: body.holidaySet ? holidaySetInfo(body.holidaySet).rule : "none" };
    await tx.update(calendars).set({ ...(body.timeZone ? { timeZone: body.timeZone } : {}), ...(body.weekly ? { weekly: body.weekly } : {}), ...holidays })
      .where(eq(calendars.id, cal.id));
    // What the zone and the holiday set were, beside what they became: both change which days the line is open.
    const changes = { ...(body.timeZone && body.timeZone !== cal.timeZone ? { timeZone: { before: cal.timeZone, after: body.timeZone } } : {}),
      ...(body.holidaySet !== undefined && body.holidaySet !== cal.holidaySet ? { holidaySet: { before: cal.holidaySet, after: body.holidaySet } } : {}) };
    await logAccess(tx, { userId: actor.userId, action: "admin.hours.update", subject: `calendar:${cal.id}`, req: actor.req,
      detail: { fields: Object.keys(body), ...changes } });
    return readHours(tenantId, tx);
  });
}

/**
 * One per date: a dated day replaces whatever that date held. Null while the tenant has no calendar: making one here would create an
 * always-open week behind the admin's back, and lift `no_line_hours`.
 */
export async function setDay(actor: { userId: string; req: Request }, tenantId: string, body: z.infer<typeof dayPost>): Promise<AdminDay | null> {
  return db.transaction(async tx => {
    const [cal] = await tx.select().from(calendars).where(eq(calendars.tenantId, tenantId)).for("update");
    if (!cal) return null;
    const reason = body.reason || null;
    const [row] = await tx.insert(calendarDays).values({ id: newId("cdy"), calendarId: cal.id, date: body.date, kind: body.kind, intervals: null, reason })
      .onConflictDoUpdate({ target: [calendarDays.calendarId, calendarDays.date], set: { kind: body.kind, intervals: null, reason } }).returning();
    await logAccess(tx, { userId: actor.userId, action: "admin.hours.day_set", subject: `calendar:${cal.id}`, req: actor.req,
      detail: { dayId: row.id, date: body.date, kind: body.kind, reason } });
    return { id: row.id, date: row.date, kind: row.kind as "open" | "closed", reason: row.reason };
  });
}

export async function deleteDay(actor: { userId: string; req: Request }, tenantId: string, dayId: string): Promise<boolean> {
  return db.transaction(async tx => {
    const [cal] = await tx.select().from(calendars).where(eq(calendars.tenantId, tenantId));
    if (!cal) return false;
    const [gone] = await tx.delete(calendarDays).where(and(eq(calendarDays.id, dayId), eq(calendarDays.calendarId, cal.id))).returning();
    if (!gone) return false;
    await logAccess(tx, { userId: actor.userId, action: "admin.hours.day_delete", subject: `calendar:${cal.id}`, req: actor.req,
      detail: { dayId, date: gone.date, kind: gone.kind, reason: gone.reason } });
    return true;
  });
}
