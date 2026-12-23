import "server-only";
import { isEmailAddress } from "@codefox/shared/email/address.ts";
import { slugify } from "@codefox/shared/format/slug.ts";
import { newBookingId } from "./ids";
import { createHash, randomBytes } from "node:crypto";
import { buildMeetingBooked, exportableEmail } from "@codefox/shared/contracts/events";
import {
  BOOKING_LIMITS,
  DEFAULT_HOURS,
  isOpenSlot,
  isTimeZone,
  openSlots,
  parseWeeklyHours,
  type Busy,
  type SlotRules,
  type WeeklyHours,
} from "./booking-slots";
import { bookingBlocker, calendarAccount, cancelBookedEvent, createBookedEvent, hasBookingScope } from "./calendar-booking";
import { getValidAccessToken, listAllUpcomingEventsFor, withAccessToken } from "./calendar-provider";
import { fennecDue, fennecRefOf, kickFennecBookings } from "./booking-fennec";
import { crmDestination, sendCrmEvent } from "./crm-notify";
import { CRM_OUTBOX_MAX_ATTEMPTS, crmRetryDelayMs } from "./crm-outbox";
import { getCalendarConnection, getDb, getMeeting, type CalendarConnection } from "./db";
import { publicAppUrl } from "./deployment";
import type { Role } from "@codefox/shared/access";
import { notifyLeadLost } from "./notifications";
import { announceMeetingBooked, announceMeetingCancelled, announceMeetingMoved } from "./suite-events";

type BookingChangeRow = { type_id: string | null; org_id: string | null; ref: string | null };

/**
 * The host's calendar is the source of truth: the event there sends the invitation, and the sync brings the
 * meeting in. `bookings` rows record who booked what, hold a slot against two guests, and carry the guest's
 * way to cancel. Needs the database.
 */

const BOOKING_NOTE_MAX = 2000;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,58})[a-z0-9]$/;
const RESERVED_SLUGS = new Set(["cancel"]);
const MINUTE = 60_000;
const DAY = 86_400_000;
/** An older hold was abandoned by a crash between the row and the calendar. */
const HOLD_MS = 5 * MINUTE;

export interface BookingType {
  id: string;
  userId: string;
  orgId: string;
  slug: string;
  title: string;
  description: string;
  durationMin: number;
  timeZone: string;
  hours: WeeklyHours;
  bufferMin: number;
  noticeMin: number;
  horizonDays: number;
  crmLead: boolean;
  active: boolean;
  createdAt: string;
}

export interface Booking {
  id: string;
  typeId: string | null;
  userId: string;
  orgId: string;
  title: string;
  startsAt: string;
  endsAt: string;
  guestName: string;
  guestEmail: string;
  guestNote: string;
  status: "held" | "confirmed" | "cancelled";
  eventId: string | null;
  meetingUrl: string | null;
  cancelledBy: "guest" | "host" | null;
}

interface TypeRow {
  id: string;
  user_id: string;
  org_id: string;
  slug: string;
  title: string;
  description: string;
  duration_min: number;
  time_zone: string;
  hours: unknown;
  buffer_min: number;
  notice_min: number;
  horizon_days: number;
  crm_lead: boolean;
  active: boolean;
  created_at: string;
}

interface BookingRow {
  id: string;
  type_id: string | null;
  user_id: string;
  org_id: string;
  title: string;
  starts_at: string;
  ends_at: string;
  guest_name: string;
  guest_email: string;
  guest_note: string;
  status: Booking["status"];
  event_id: string | null;
  meeting_url: string | null;
  cancelled_by: Booking["cancelledBy"];
}

function toType(r: TypeRow): BookingType {
  return {
    id: r.id,
    userId: r.user_id,
    orgId: r.org_id,
    slug: r.slug,
    title: r.title,
    description: r.description,
    durationMin: r.duration_min,
    timeZone: r.time_zone,
    // Keeps a hand-edited row from taking the page down.
    hours: parseWeeklyHours(r.hours) ?? DEFAULT_HOURS,
    bufferMin: r.buffer_min,
    noticeMin: r.notice_min,
    horizonDays: r.horizon_days,
    crmLead: r.crm_lead,
    active: r.active,
    createdAt: r.created_at,
  };
}

function toBooking(r: BookingRow): Booking {
  return {
    id: r.id,
    typeId: r.type_id,
    userId: r.user_id,
    orgId: r.org_id,
    title: r.title,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    guestName: r.guest_name,
    guestEmail: r.guest_email,
    guestNote: r.guest_note,
    status: r.status,
    eventId: r.event_id,
    meetingUrl: r.meeting_url,
    cancelledBy: r.cancelled_by,
  };
}

function rulesOf(type: BookingType): SlotRules {
  return {
    durationMin: type.durationMin,
    timeZone: type.timeZone,
    hours: type.hours,
    bufferMin: type.bufferMin,
    noticeMin: type.noticeMin,
    horizonDays: type.horizonDays,
  };
}

export function bookingUrl(slug: string): string {
  return `${publicAppUrl() ?? "http://localhost:3000"}/b/${slug}`;
}

function cancelUrl(token: string): string {
  return `${publicAppUrl() ?? "http://localhost:3000"}/b/cancel/${token}`;
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export interface BookingTypeInput {
  slug: string;
  title: string;
  description: string;
  durationMin: number;
  timeZone: string;
  hours: WeeklyHours;
  bufferMin: number;
  noticeMin: number;
  horizonDays: number;
  crmLead: boolean;
  active: boolean;
}

/** "Café" is `cafe`. */
export const addressPart = (text: string): string => slugify(text, { decompose: "strip-marks", maxLength: 60, retrimAfterCut: true });

function whole(value: unknown, limits: { min: number; max: number }): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= limits.min && value <= limits.max ? value : null;
}

/** `base` is the link being edited, or the defaults, so a body names only what it changes. */
export function parseBookingTypeInput(raw: unknown, base: BookingTypeInput): BookingTypeInput | { error: string } {
  if (!raw || typeof raw !== "object") return { error: "Send the link's settings as an object" };
  const body = raw as Record<string, unknown>;
  const out = { ...base };

  if (body.title !== undefined) {
    if (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 120) {
      return { error: "Give the meeting a name of up to 120 characters" };
    }
    out.title = body.title.trim();
  }
  if (body.description !== undefined) {
    if (typeof body.description !== "string" || body.description.length > 1000) {
      return { error: "Keep the description under 1,000 characters" };
    }
    out.description = body.description.trim();
  }
  if (body.slug !== undefined) {
    if (typeof body.slug === "string" && RESERVED_SLUGS.has(body.slug)) {
      return { error: `"${body.slug}" is an address the booking pages use themselves. Choose another.` };
    }
    if (typeof body.slug !== "string" || !SLUG.test(body.slug)) {
      return { error: "The link's address is 3 to 60 lower-case letters, numbers and hyphens" };
    }
    out.slug = body.slug;
  }
  if (body.durationMin !== undefined) {
    const n = whole(body.durationMin, BOOKING_LIMITS.durationMin);
    if (n === null) return { error: "A meeting lasts a whole number of minutes, from 5 to 480" };
    out.durationMin = n;
  }
  if (body.bufferMin !== undefined) {
    const n = whole(body.bufferMin, BOOKING_LIMITS.bufferMin);
    if (n === null) return { error: "The gap around other meetings is a whole number of minutes, from 0 to 240" };
    out.bufferMin = n;
  }
  if (body.noticeMin !== undefined) {
    const n = whole(body.noticeMin, BOOKING_LIMITS.noticeMin);
    if (n === null) return { error: "The notice you need is a whole number of hours, from none to 30 days" };
    out.noticeMin = n;
  }
  if (body.horizonDays !== undefined) {
    const n = whole(body.horizonDays, BOOKING_LIMITS.horizonDays);
    if (n === null) return { error: "People can book a whole number of days ahead, from 1 to 60" };
    out.horizonDays = n;
  }
  if (body.timeZone !== undefined) {
    if (!isTimeZone(body.timeZone)) return { error: "That is not a time zone this server knows" };
    out.timeZone = body.timeZone;
  }
  if (body.hours !== undefined) {
    const hours = parseWeeklyHours(body.hours);
    if (!hours) return { error: "Each day's hours need a start before their end, in order, without overlapping" };
    out.hours = hours;
  }
  for (const key of ["crmLead", "active"] as const) {
    if (body[key] !== undefined) {
      if (typeof body[key] !== "boolean") return { error: `${key} is true or false` };
      out[key] = body[key];
    }
  }
  return out;
}

export function defaultBookingTypeInput(timeZone: string): BookingTypeInput {
  return {
    slug: "",
    title: "",
    description: "",
    durationMin: 30,
    timeZone: isTimeZone(timeZone) ? timeZone : "UTC",
    hours: DEFAULT_HOURS,
    bufferMin: 0,
    noticeMin: 240,
    horizonDays: 30,
    crmLead: false,
    active: true,
  };
}

const TYPE_COLUMNS =
  "id, user_id, org_id, slug, title, description, duration_min, time_zone, hours, buffer_min, notice_min, horizon_days, crm_lead, active, created_at";
const BOOKING_COLUMNS =
  "id, type_id, user_id, org_id, title, starts_at, ends_at, guest_name, guest_email, guest_note, status, event_id, meeting_url, cancelled_by";

/** The oldest of their active links; null when they have none or are no member. */
export async function defaultBookingLinkFor(email: string): Promise<{ url: string; title: string } | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db<Array<{ slug: string; title: string }>>`
    select t.slug, t.title from booking_types t join users u on u.id = t.user_id
     where lower(u.email) = ${email.trim().toLowerCase()} and t.active
     order by t.created_at asc, t.id asc limit 1`;
  return row ? { url: bookingUrl(row.slug), title: row.title } : null;
}

export async function listBookingTypes(userId: string): Promise<BookingType[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<TypeRow[]>`
    select ${db.unsafe(TYPE_COLUMNS)} from booking_types where user_id = ${userId} order by created_at`;
  return rows.map(toType);
}

export async function getBookingType(id: string, userId: string): Promise<BookingType | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db<TypeRow[]>`
    select ${db.unsafe(TYPE_COLUMNS)} from booking_types where id = ${id} and user_id = ${userId}`;
  return row ? toType(row) : null;
}

export interface PublicBookingType {
  type: BookingType;
  host: { name: string; email: string };
}

/** Live, and owned by somebody who still has an account. */
export async function getPublicBookingType(slug: string): Promise<PublicBookingType | null> {
  const db = getDb();
  if (!db || !SLUG.test(slug)) return null;
  const [row] = await db<Array<TypeRow & { host_name: string | null; host_email: string }>>`
    select ${db.unsafe(TYPE_COLUMNS.split(", ").map((c) => `t.${c}`).join(", "))}, u.name as host_name, u.email as host_email
      from booking_types t join users u on u.id = t.user_id
     where t.slug = ${slug} and t.active and u.deactivated_at is null`;
  if (!row) return null;
  return { type: toType(row), host: { name: row.host_name?.trim() || row.host_email, email: row.host_email } };
}

/** `slug_taken` when another link has the address. */
export async function createBookingType(
  owner: { userId: string; orgId: string },
  input: BookingTypeInput,
): Promise<BookingType | "slug_taken"> {
  const db = getDb();
  if (!db) throw new Error("Booking links need the install's database");
  const rows = await db<TypeRow[]>`
    insert into booking_types
      (id, user_id, org_id, slug, title, description, duration_min, time_zone, hours, buffer_min, notice_min, horizon_days, crm_lead, active)
    values
      (${newBookingId("bt")}, ${owner.userId}, ${owner.orgId}, ${input.slug}, ${input.title}, ${input.description},
       ${input.durationMin}, ${input.timeZone}, ${db.json(input.hours)}, ${input.bufferMin}, ${input.noticeMin},
       ${input.horizonDays}, ${input.crmLead}, ${input.active})
    on conflict (slug) do nothing
    returning ${db.unsafe(TYPE_COLUMNS)}`;
  return rows[0] ? toType(rows[0]) : "slug_taken";
}

export async function updateBookingType(
  id: string,
  userId: string,
  input: BookingTypeInput,
): Promise<BookingType | "slug_taken" | null> {
  const db = getDb();
  if (!db) return null;
  const [clash] = await db`select 1 from booking_types where slug = ${input.slug} and id <> ${id}`;
  if (clash) return "slug_taken";
  const rows = await db<TypeRow[]>`
    update booking_types set
      slug = ${input.slug}, title = ${input.title}, description = ${input.description},
      duration_min = ${input.durationMin}, time_zone = ${input.timeZone}, hours = ${db.json(input.hours)},
      buffer_min = ${input.bufferMin}, notice_min = ${input.noticeMin}, horizon_days = ${input.horizonDays},
      crm_lead = ${input.crmLead}, active = ${input.active}, updated_at = arctic_now()
    where id = ${id} and user_id = ${userId}
    returning ${db.unsafe(TYPE_COLUMNS)}`;
  return rows[0] ? toType(rows[0]) : null;
}

/** Meetings already booked through it stay booked. */
export async function deleteBookingType(id: string, userId: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const rows = await db`delete from booking_types where id = ${id} and user_id = ${userId} returning id`;
  return rows.length > 0;
}

export async function listUpcomingBookings(userId: string, now = new Date()): Promise<Booking[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<BookingRow[]>`
    select ${db.unsafe(BOOKING_COLUMNS)} from bookings
     where user_id = ${userId} and status = 'confirmed' and ends_at > ${now.toISOString()}
     order by starts_at limit 100`;
  return rows.map(toBooking);
}

interface CalendarRead {
  busy: Busy[];
  /** By event id; null when a page may have been cut short. */
  events: Map<string, Busy> | null;
}

const PAGE = 250;
/**
 * A page this full may have been cut short. Well under the page size: a provider drops cancelled entries
 * before we count, and reconciling against a short read would cancel bookings that are still in the calendar.
 */
const MAYBE_CUT = 150;

/** A week per read, so one page is never the limit. */
async function readCalendar(conn: CalendarConnection, from: number, to: number): Promise<CalendarRead> {
  const windows: Array<[number, number]> = [];
  for (let start = from; start < to; start += 7 * DAY) windows.push([start, Math.min(start + 7 * DAY, to)]);
  const pages = await withAccessToken(conn, (token) =>
    Promise.all(
      windows.map(([a, b]) =>
        listAllUpcomingEventsFor(conn, token, {
          fromISO: new Date(a).toISOString(),
          toISO: new Date(b).toISOString(),
          maxResults: PAGE,
        }),
      ),
    ),
  );
  const busy: Busy[] = [];
  const events = new Map<string, Busy>();
  for (const event of pages.flat()) {
    // An all-day entry never blocks: it is usually a birthday or a holiday, and the read carries no "busy" flag.
    if (event.isAllDay) continue;
    const span = { start: Date.parse(event.start), end: Date.parse(event.end) };
    if (Number.isNaN(span.start) || Number.isNaN(span.end)) continue;
    events.set(event.id, span);
    // The host declined it.
    if (event.attendees.some((a) => a.self && a.responseStatus === "declined")) continue;
    busy.push(span);
  }
  return { busy, events: pages.some((p) => p.length >= MAYBE_CUT) ? null : events };
}

/** What Arctic holds or has booked for this person, whatever their calendar says yet. */
async function ownBusy(userId: string, now: number): Promise<Busy[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<Array<{ starts_at: string; ends_at: string }>>`
    select starts_at, ends_at from bookings
     where user_id = ${userId} and ends_at > ${new Date(now).toISOString()}
       and (status = 'confirmed' or (status = 'held' and created_at > ${new Date(now - HOLD_MS).toISOString()}))`;
  return rows.map((r) => ({ start: Date.parse(r.starts_at), end: Date.parse(r.ends_at) }));
}

/**
 * The calendar wins: a booking deleted there is cancelled here, a moved one takes its new time. Only bookings
 * this read can speak for: in the calendar just read, inside the window, in a read not cut short, and older
 * than two minutes, because a provider can be slow to list what it accepted.
 */
async function reconcile(conn: CalendarConnection, read: CalendarRead, from: number, to: number, now: number): Promise<void> {
  const db = getDb();
  if (!db || !read.events) return;
  const rows = await db<Array<{ id: string; event_id: string; starts_at: string; ends_at: string }>>`
    select id, event_id, starts_at, ends_at from bookings
     where user_id = ${conn.userId} and status = 'confirmed' and event_id is not null
       and calendar_account = ${calendarAccount(conn)}
       and starts_at >= ${new Date(from).toISOString()} and ends_at <= ${new Date(to).toISOString()}
       and updated_at < ${new Date(now - 2 * MINUTE).toISOString()}`;
  for (const row of rows) {
    const event = read.events.get(row.event_id);
    if (!event) {
      await db.begin(async (tx) => {
        const [gone] = await tx<BookingChangeRow[]>`
          update bookings set status = 'cancelled', cancelled_by = 'host', cancelled_at = arctic_now(), updated_at = arctic_now(),
                 fennec_due_at = ${fennecDue()}, fennec_attempts = 0
           where id = ${row.id} and status = 'confirmed'
           returning type_id, org_id, ref`;
        if (gone) await announceMeetingCancelled(tx, { bookingId: row.id, bookingTypeId: gone.type_id, orgId: gone.org_id, ref: gone.ref, by: "host" });
      });
    } else if (event.start !== Date.parse(row.starts_at) || event.end !== Date.parse(row.ends_at)) {
      // Moved onto a time another booking holds: leave the row; the calendar read still blocks the real time.
      const startsAt = new Date(event.start).toISOString();
      await db
        .begin(async (tx) => {
          const [moved] = await tx<BookingChangeRow[]>`
            update bookings set starts_at = ${startsAt}, ends_at = ${new Date(event.end).toISOString()}, updated_at = arctic_now(),
                   fennec_due_at = ${fennecDue()}, fennec_attempts = 0
             where id = ${row.id}
             returning type_id, org_id, ref`;
          // Only a new start is announced, not a new length.
          if (moved && event.start !== Date.parse(row.starts_at)) await announceMeetingMoved(tx, { bookingId: row.id, bookingTypeId: moved.type_id, orgId: moved.org_id, ref: moved.ref, startsAt });
        })
        .catch(() => {});
    }
  }
  kickFennecBookings();
}

const CACHE_MS = MINUTE;
/** Past one round of `followBookedCalendars`, so a change made just before a meeting is seen after it. */
const LATE_MS = 15 * MINUTE;
const calendarCache = new Map<string, { at: number; to: number; read: CalendarRead }>();

/** Call it when something about a calendar has just changed. */
export function forgetCalendar(userId: string): void {
  calendarCache.delete(userId);
}

/**
 * Read at most once a minute per person, so a popular page cannot spend the host's provider quota. Each fresh
 * read reconciles.
 */
async function calendarFor(conn: CalendarConnection, now: number): Promise<CalendarRead> {
  const cached = calendarCache.get(conn.userId);
  if (cached && now - cached.at <= CACHE_MS && now >= cached.at) return cached.read;
  const to = now + BOOKING_LIMITS.horizonDays.max * DAY;
  const from = now - LATE_MS;
  const read = await readCalendar(conn, from, to);
  await reconcile(conn, read, from, to, now);
  calendarCache.set(conn.userId, { at: now, to, read });
  return read;
}

/** For a screen that lists bookings. Quiet on failure: the list is then as fresh as the last read. */
export async function syncBookings(userId: string, now = Date.now()): Promise<void> {
  const conn = await getCalendarConnection(userId);
  if (!conn || bookingBlocker(conn)) return;
  await calendarFor(conn, now).catch(() => {});
}

const FOLLOW_EVERY_MS = 10 * MINUTE;
let followedAt = 0;

/**
 * Every ten minutes, so a meeting its host moves or deletes is known, and told to Fennec, before anybody opens
 * a page.
 */
export async function followBookedCalendars(now = Date.now()): Promise<void> {
  const db = getDb();
  if (!db || now - followedAt < FOLLOW_EVERY_MS) return;
  followedAt = now;
  const hosts = await db<{ user_id: string }[]>`
    select distinct user_id from bookings where status = 'confirmed' and starts_at > ${new Date(now - LATE_MS).toISOString()}`;
  for (const host of hosts) await syncBookings(host.user_id, now);
}

export type Unavailable = "no_calendar" | "ics" | "org_calendar" | "needs_reconnect" | "needs_consent" | "calendar_error";

export async function slotsFor(
  type: BookingType,
  window: { from: number; to: number },
  now = Date.now(),
): Promise<{ slots: number[] } | { unavailable: Unavailable }> {
  const conn = await getCalendarConnection(type.userId);
  const blocker = bookingBlocker(conn);
  if (blocker || !conn) return { unavailable: blocker ?? "no_calendar" };
  let read: CalendarRead;
  try {
    read = await calendarFor(conn, now);
  } catch (err) {
    console.error(`[booking] calendar read failed for ${type.userId}: ${err instanceof Error ? err.name : "error"}`);
    return { unavailable: "calendar_error" };
  }
  const busy = [...read.busy, ...(await ownBusy(type.userId, now))];
  return { slots: openSlots(rulesOf(type), busy, now, window) };
}

export interface BookingRequest {
  start: number;
  guestName: string;
  guestEmail: string;
  note: string;
  guestTimeZone: string | null;
  /** Opaque here; null or absent for none. */
  ref?: string | null;
}

/** It becomes an event title and a mail subject: a line break in it is somebody writing a second subject line. */
function oneLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
}

/** A string is the sentence that says what is missing. */
export function parseBookingRequest(raw: unknown, now = Date.now()): BookingRequest | { error: string } {
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const start = typeof body.start === "string" && body.start.length <= 40 ? Date.parse(body.start) : NaN;
  // Refused here, it costs no calendar read.
  if (Number.isNaN(start) || start < now || start > now + (BOOKING_LIMITS.horizonDays.max + 1) * DAY) {
    return { error: "Pick one of the times offered" };
  }
  const name = typeof body.name === "string" ? oneLine(body.name) : "";
  if (!name || name.length > 120) return { error: "Tell us your name" };
  // The check the invitation and the CRM's contract make, made while the guest can still fix it.
  const email = typeof body.email === "string" && isEmailAddress(body.email.trim()) ? exportableEmail(body.email) : null;
  if (!email) return { error: "Enter an email address the invitation can reach" };
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (note.length > BOOKING_NOTE_MAX) return { error: "Keep your note under 2,000 characters" };
  // Kept exactly as it came, or the booking is refused: a changed reference names nothing.
  const ref = body.ref === undefined || body.ref === null || body.ref === "" ? null : body.ref;
  if (ref !== null && (typeof ref !== "string" || !BOOKING_REF_SHAPE.test(ref))) return { error: "This booking link is damaged. Open it again from where you found it" };
  return { start, guestName: name, guestEmail: email, note, guestTimeZone: isTimeZone(body.timeZone) ? body.timeZone : null, ref };
}

/** What survives a URL and a calendar description untouched. */
const BOOKING_REF_SHAPE = /^[A-Za-z0-9._~-]{1,200}$/;

/**
 * A booking mails an invitation from the host's address to whatever address the form names, so these limits
 * keep a public link from being a tool for sending mail.
 */
const MAX_OPEN_PER_GUEST = 2;
const MAX_PER_HOST_PER_DAY = 30;

export type BookOutcome =
  | { ok: true; booking: Booking; cancelUrl: string }
  /**
   * `limit`: this guest, or this host today, has booked all a link allows. `unavailable`: the link cannot take
   * bookings now. `calendar`: the host's calendar refused it.
   */
  | { ok: false; reason: "taken" | "limit" | "unavailable" | "calendar" };

/**
 * The order keeps two guests off one slot and a failed write from leaving a ghost: read the calendar fresh,
 * take a hold under a per-person lock, write the event, then confirm the hold or drop it.
 */
export async function book(
  { type, host }: PublicBookingType,
  request: BookingRequest,
  now = Date.now(),
): Promise<BookOutcome> {
  const db = getDb();
  const conn = await getCalendarConnection(type.userId);
  if (!db || !conn || bookingBlocker(conn)) return { ok: false, reason: "unavailable" };

  const start = request.start;
  const end = start + type.durationMin * MINUTE;
  const reach = type.bufferMin * MINUTE;
  // A start outside the link's hours needs no calendar to refuse.
  if (!isOpenSlot(rulesOf(type), [], now, start)) return { ok: false, reason: "taken" };
  const since = new Date(now - DAY).toISOString();
  const [counts] = await db<Array<{ guest: number; day: number }>>`
    select count(*) filter (where guest_email = ${request.guestEmail} and ends_at > ${new Date(now).toISOString()})::int as guest,
           count(*) filter (where created_at > ${since})::int as day
      from bookings where user_id = ${type.userId} and status in ('held', 'confirmed')`;
  if (counts && (counts.guest >= MAX_OPEN_PER_GUEST || counts.day >= MAX_PER_HOST_PER_DAY)) return { ok: false, reason: "limit" };

  let token: string;
  let calendar: Busy[];
  try {
    token = await getValidAccessToken(conn);
    // Never the remembered read: this must be true now.
    calendar = (await readCalendar(conn, start - reach - DAY, end + reach + DAY)).busy;
  } catch {
    return { ok: false, reason: "unavailable" };
  }

  const id = newBookingId("bk");
  const cancelToken = randomBytes(32).toString("base64url");
  const startsAt = new Date(start).toISOString();
  const endsAt = new Date(end).toISOString();
  const held = await db.begin(async (tx) => {
    // One booking at a time per host: the check and the insert are one step to anyone else.
    await tx`select pg_advisory_xact_lock(hashtext(${`booking:${type.userId}`}))`;
    await tx`
      delete from bookings
       where user_id = ${type.userId} and status = 'held' and created_at <= ${new Date(now - HOLD_MS).toISOString()}`;
    const own = await tx<Array<{ starts_at: string; ends_at: string; guest_email: string }>>`
      select starts_at, ends_at, guest_email from bookings
       where user_id = ${type.userId} and status in ('held', 'confirmed') and ends_at > ${new Date(now).toISOString()}`;
    // Counted again under the lock; the count above only saved a calendar read.
    if (own.filter((r) => r.guest_email === request.guestEmail).length >= MAX_OPEN_PER_GUEST) return "limit" as const;
    const busy = [...calendar, ...own.map((r) => ({ start: Date.parse(r.starts_at), end: Date.parse(r.ends_at) }))];
    if (!isOpenSlot(rulesOf(type), busy, now, start)) return "taken" as const;
    const rows = await tx`
      insert into bookings
        (id, type_id, user_id, org_id, title, starts_at, ends_at, guest_name, guest_email, guest_note, guest_time_zone,
         status, calendar_account, cancel_token_hash, ref)
      values
        (${id}, ${type.id}, ${type.userId}, ${type.orgId}, ${type.title}, ${startsAt}, ${endsAt}, ${request.guestName},
         ${request.guestEmail}, ${request.note}, ${request.guestTimeZone}, 'held', ${calendarAccount(conn)}, ${hashToken(cancelToken)},
         ${request.ref ?? null})
      on conflict do nothing
      returning id`;
    return rows.length > 0 ? ("held" as const) : ("taken" as const);
  });
  if (held !== "held") return { ok: false, reason: held };

  const link = cancelUrl(cancelToken);
  let event;
  try {
    event = await createBookedEvent(conn, token, {
      bookingId: id.replace(/[^a-zA-Z0-9]/g, ""),
      title: `${type.title}: ${request.guestName} and ${host.name}`,
      description: [
        request.note,
        `Booked through ${bookingUrl(type.slug)}`,
        `Need to cancel? ${link}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
      startISO: startsAt,
      endISO: endsAt,
      guests: [{ name: request.guestName, email: request.guestEmail }],
    });
  } catch (err) {
    await db`delete from bookings where id = ${id} and status = 'held'`;
    console.error(`[booking] calendar refused booking for ${type.userId}: ${err instanceof Error ? err.name : "error"}`);
    return { ok: false, reason: "calendar" };
  }

  // Offered from a record in Fennec, so no second lead, unless Fennec turns out not to know the reference
  // (`drainFennecBookings` asks for the lead then).
  const offered = fennecRefOf(request.ref) !== null && fennecDue() !== null;
  const tellCrm = type.crmLead && crmDestination() !== null && !offered;
  // Confirmed and announced in one transaction, once per booking.
  const row = await db.begin(async (tx) => {
    const [confirmed] = await tx<BookingRow[]>`
      update bookings set
        status = 'confirmed', event_id = ${event.eventId}, meeting_url = ${event.meetingUrl},
        crm_state = ${tellCrm ? "pending" : "none"}, crm_next_attempt_at = ${tellCrm ? new Date(now).toISOString() : null},
        fennec_due_at = ${fennecDue()}, updated_at = arctic_now()
      where id = ${id}
      returning ${tx.unsafe(BOOKING_COLUMNS)}`;
    await announceMeetingBooked(tx, { bookingId: id, bookingTypeId: type.id, orgId: type.orgId, ref: request.ref ?? null });
    return confirmed;
  });
  forgetCalendar(type.userId);
  if (tellCrm) kickBookingLeads();
  kickFennecBookings();
  return { ok: true, booking: toBooking(row!), cancelUrl: link };
}

export interface CancellableBooking extends Booking {
  hostName: string;
  guestTimeZone: string | null;
  /**
   * Null for a booking through a link from a Fennec record: whoever holds that link must not read here whom it
   * was for.
   */
  shownGuest: string | null;
}

/** Only while it can still be cancelled. */
export async function getBookingByCancelToken(token: string): Promise<CancellableBooking | null> {
  const db = getDb();
  if (!db || !token || token.length > 100) return null;
  const [row] = await db<Array<BookingRow & { host_name: string | null; host_email: string; guest_time_zone: string | null; ref: string | null }>>`
    select ${db.unsafe(BOOKING_COLUMNS.split(", ").map((c) => `b.${c}`).join(", "))}, b.guest_time_zone, b.ref,
           u.name as host_name, u.email as host_email
      from bookings b join users u on u.id = b.user_id
     where b.cancel_token_hash = ${hashToken(token)} and b.status <> 'held'`;
  if (!row) return null;
  const hostName = row.host_name?.trim() || row.host_email;
  return { ...toBooking(row), hostName, guestTimeZone: row.guest_time_zone, shownGuest: fennecRefOf(row.ref) ? null : row.guest_name };
}

/**
 * `cancelled_unsynced`: recorded here, but its calendar is no longer connected, so nobody was told and the
 * event may still be there. `failed`: the calendar could not be reached; nothing changed.
 */
export type CancelOutcome = "cancelled" | "cancelled_unsynced" | "already" | "failed";

/**
 * The event leaves the calendar first, then it is recorded: Arctic never says "cancelled" about a meeting it
 * could have removed and did not. Once that calendar is gone for good it is recorded anyway, or a guest could
 * not cancel at all, and the caller says what was not done.
 */
export async function cancelBooking(booking: Booking, by: "guest" | "host"): Promise<CancelOutcome> {
  const db = getDb();
  if (!db) return "failed";
  if (booking.status === "cancelled") return "already";
  let synced = true;
  if (booking.eventId) {
    const conn = await getCalendarConnection(booking.userId);
    const [account] = await db<Array<{ calendar_account: string | null }>>`
      select calendar_account from bookings where id = ${booking.id}`;
    if (!conn || !hasBookingScope(conn) || account?.calendar_account !== calendarAccount(conn)) {
      synced = false;
    } else {
      try {
        const message = by === "guest" ? `${booking.guestName} cancelled this booking.` : "This booking was cancelled.";
        await cancelBookedEvent(conn, await getValidAccessToken(conn), booking.eventId, message);
      } catch (err) {
        console.error(`[booking] cancel failed for ${booking.id}: ${err instanceof Error ? err.name : "error"}`);
        return "failed";
      }
    }
  }
  // Cancelled and announced together, once: a second cancel finds no confirmed row.
  await db.begin(async (tx) => {
    const [gone] = await tx<BookingChangeRow[]>`
      update bookings set status = 'cancelled', cancelled_by = ${by}, cancelled_at = arctic_now(), updated_at = arctic_now(),
             fennec_due_at = ${fennecDue()}, fennec_attempts = 0
       where id = ${booking.id} and status = 'confirmed'
       returning type_id, org_id, ref`;
    if (gone) await announceMeetingCancelled(tx, { bookingId: booking.id, bookingTypeId: gone.type_id, orgId: gone.org_id, ref: gone.ref, by });
  });
  forgetCalendar(booking.userId);
  kickFennecBookings();
  return synced ? "cancelled" : "cancelled_unsynced";
}

export async function getOwnBooking(id: string, userId: string): Promise<Booking | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db<BookingRow[]>`
    select ${db.unsafe(BOOKING_COLUMNS)} from bookings where id = ${id} and user_id = ${userId}`;
  return row ? toBooking(row) : null;
}

/**
 * The meeting once the calendar has brought it in and this viewer may see it, their Booking page when it was
 * booked with them, else null.
 */
export async function bookingHome(id: string, viewer: { orgId: string; userId: string; email: string; role: Role }): Promise<string | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db<{ user_id: string; event_id: string | null }[]>`
    select user_id, event_id from bookings where id = ${id} and org_id = ${viewer.orgId}`;
  if (!row) return null;
  if (row.event_id) {
    // The sync keys a meeting `<event id>:<start>` (lib/sync.ts).
    const [found] = await db<{ id: string }[]>`
      select id from meetings
       where created_by = ${row.user_id} and org_id = ${viewer.orgId} and split_part(calendar_event_id, ':', 1) = ${row.event_id}
       order by started_at desc limit 1`;
    if (found && (await getMeeting(found.id, viewer.orgId, viewer.userId, viewer.email, viewer.role))) return `/?meeting=${encodeURIComponent(found.id)}`;
  }
  return row.user_id === viewer.userId ? "/?view=booking" : null;
}

/** A drain that died mid-send frees the row when this runs out. */
const CRM_LEASE_MS = 2 * MINUTE;

/**
 * Retried like the meetings (lib/crm-outbox.ts, almost four days), with the state on the booking's own row.
 * One given up on is told to the host. If the bridge was switched off since, the row settles without sending.
 */
export async function drainBookingLeads(now = new Date()): Promise<{ sent: number; failed: number }> {
  const db = getDb();
  const out = { sent: 0, failed: 0 };
  if (!db) return out;
  // The due time moves a lease ahead in the statement that picks the rows, so two drains at once never send one
  // twice.
  const lease = new Date(now.getTime() + CRM_LEASE_MS).toISOString();
  const due = await db<
    Array<BookingRow & { crm_attempts: number; host_email: string; host_name: string | null }>
  >`
    with claimed as (
      update bookings set crm_next_attempt_at = ${lease}
       where id in (
         select id from bookings
          where crm_state = 'pending' and crm_next_attempt_at <= ${now.toISOString()}
          order by crm_next_attempt_at limit 25
          for update skip locked)
      returning *)
    select ${db.unsafe(BOOKING_COLUMNS.split(", ").map((c) => `b.${c}`).join(", "))}, b.crm_attempts,
           u.email as host_email, u.name as host_name
      from claimed b join users u on u.id = b.user_id`;
  for (const row of due) {
    let outcome: Awaited<ReturnType<typeof sendCrmEvent>>;
    try {
      outcome = await sendCrmEvent(
        buildMeetingBooked({
          orgId: row.org_id,
          emittedAt: now.toISOString(),
          bookingId: row.id,
          title: row.title,
          startsAt: row.starts_at,
          durationMin: Math.round((Date.parse(row.ends_at) - Date.parse(row.starts_at)) / MINUTE),
          hostEmail: row.host_email,
          hostName: row.host_name,
          guestEmail: row.guest_email,
          guestName: row.guest_name,
          note: row.guest_note || null,
          meetingUrl: row.meeting_url,
        }),
      );
    } catch (err) {
      // The builder refused the row; no retry will change that.
      outcome = { status: "failed", reason: err instanceof Error ? err.message.slice(0, 200) : "invalid" };
      row.crm_attempts = CRM_OUTBOX_MAX_ATTEMPTS;
    }
    if (outcome.status === "delivered" || outcome.status === "skipped") {
      await db`
        update bookings set crm_state = ${outcome.status === "delivered" ? "sent" : "none"}, crm_next_attempt_at = null,
               crm_last_error = null, updated_at = arctic_now()
         where id = ${row.id}`;
      if (outcome.status === "delivered") out.sent++;
      continue;
    }
    const attempts = row.crm_attempts + 1;
    const gaveUp = attempts >= CRM_OUTBOX_MAX_ATTEMPTS;
    await db`
      update bookings set crm_state = ${gaveUp ? "failed" : "pending"}, crm_attempts = ${attempts},
             crm_next_attempt_at = ${gaveUp ? null : new Date(now.getTime() + crmRetryDelayMs(attempts)).toISOString()},
             crm_last_error = ${outcome.reason.slice(0, 500)}, updated_at = arctic_now()
       where id = ${row.id}`;
    out.failed++;
    if (gaveUp) {
      console.error(`[booking] gave up telling the CRM about booking ${row.id}: ${outcome.reason}`);
      await notifyLeadLost({ userId: row.user_id, title: row.title });
    }
  }
  return out;
}

/** `since` is YYYY-MM-DD. Returns how many. */
export async function requeueFailedBookingLeads(since: string | null, now = new Date()): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  const rows = await db`
    update bookings set crm_state = 'pending', crm_attempts = 0, crm_next_attempt_at = ${now.toISOString()}, updated_at = arctic_now()
     where crm_state = 'failed' and starts_at >= ${since ?? ""}`;
  return rows.count;
}

let draining: Promise<unknown> | null = null;

/** Does not wait; a call while one runs is dropped, because the loop comes round again. */
export function kickBookingLeads(): void {
  if (draining) return;
  draining = drainBookingLeads()
    .catch((err) => console.error(`[booking] CRM drain failed: ${err instanceof Error ? err.message : "failed"}`))
    .finally(() => {
      draining = null;
    });
}
