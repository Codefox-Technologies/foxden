import "server-only";
import { createHash } from "node:crypto";
import ICAL from "ical.js";
import { OutboundBlockedError, pinnedGet, resolveOutboundAddresses } from "@codefox/shared/net/outbound.ts";
import { zoneOffsetMs } from "@codefox/shared/time/zone.ts";
import { isOrgEmail } from "./attendees";
import {
  meetingUrlInText,
  type CalendarEvent,
  type CalendarEventAttendee,
  type CalendarEventResponseStatus,
  type ListAllUpcomingEventsOptions,
  type ListUpcomingMeetEventsOptions,
  type ListUpcomingMeetEventsResult,
  type UpcomingEvent,
} from "./calendar-shared";

/**
 * The iCal address is a bearer secret: it is stored encrypted, where a refresh token goes, and never appears
 * in an error, a log line or a response. A failed download throws, so a bad read never cancels a meeting.
 */

const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const MAX_OCCURRENCES = 2_000;
// Steps from the series' first DTSTART: a daily standup that began years ago takes thousands to reach this
// week.
const MAX_STEPS = 100_000;
const CACHE_MS = 55_000;

/**
 * Every message is safe to show: none carries the address. `revoked` means only a fresh link fixes it, so the
 * sync stops asking.
 */
export class IcsFetchError extends Error {
  constructor(message: string, readonly revoked = false) {
    super(message);
  }
}

function statusError(status: number): IcsFetchError {
  if (status === 401 || status === 403) {
    return new IcsFetchError(
      "The calendar provider refused this link. It was probably reset or unpublished; copy the private address again and reconnect.",
      true,
    );
  }
  if (status === 404 || status === 410) {
    return new IcsFetchError(
      "This calendar link no longer exists. It was probably reset or the calendar was deleted; copy the private address again and reconnect.",
      true,
    );
  }
  if (status === 429) return new IcsFetchError("The calendar provider is limiting requests. Arctic will try again shortly.");
  if (status >= 500) return new IcsFetchError(`The calendar provider had an error (${status}). Arctic will try again.`);
  return new IcsFetchError(`The calendar link answered ${status}.`);
}

/** `webcal://` is https by another name. */
export function normalizeIcsUrl(raw: string): string {
  const trimmed = raw.trim().replace(/^webcals?:\/\//i, "https://");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new IcsFetchError("That is not a link.");
  }
  if (url.protocol !== "https:") throw new IcsFetchError("The calendar link must start with https://.");
  if (url.username || url.password) throw new IcsFetchError("The calendar link must not carry a username or password.");
  return url.toString();
}

/**
 * Dials only `address`, the one the guard vetted, so the name cannot be rebound to a private address between
 * the check and the connect.
 */
export type IcsGet = (url: URL, address: string) => Promise<{ status: number; headers: Record<string, string>; body: Buffer }>;

const pinned: IcsGet = (url, address) =>
  pinnedGet({
    url,
    address,
    headers: { accept: "text/calendar" },
    timeoutMs: TIMEOUT_MS,
    timeoutLabel: "calendar download",
    // One byte over the cap, to tell a feed past it from one exactly at it.
    maxBytes: MAX_BYTES + 1,
  });

/** Resolves once and refuses this box's own network; the caller dials the answer. */
async function vettedAddress(url: URL): Promise<string> {
  try {
    // The suite's one block list, which also matches the hex form of a v4-mapped address (`[::ffff:7f00:1]`).
    const addrs = await resolveOutboundAddresses(url.toString(), { subject: "calendar link", requireHttps: true, blockMulticast: true });
    return addrs[0]!.address;
  } catch (err) {
    if (err instanceof OutboundBlockedError && /did not resolve/.test(err.message)) {
      throw new IcsFetchError("The calendar link's host could not be found.");
    }
    throw new IcsFetchError("The calendar link must point to a public server.");
  }
}

/** https, public hosts only, connected to the vetted address, bounded in time and size. */
export async function fetchIcs(rawUrl: string, get: IcsGet = pinned): Promise<string> {
  let url = new URL(normalizeIcsUrl(rawUrl));
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const address = await vettedAddress(url);
    let res: Awaited<ReturnType<IcsGet>>;
    try {
      res = await get(url, address);
    } catch {
      throw new IcsFetchError("The calendar link could not be reached.");
    }
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.location;
      if (!next) break;
      url = new URL(normalizeIcsUrl(new URL(next, url).toString()));
      continue;
    }
    if (res.status < 200 || res.status >= 300) throw statusError(res.status);
    if (res.body.byteLength > MAX_BYTES) throw new IcsFetchError("The calendar is larger than 5 MB.");
    const text = res.body.toString("utf8");
    if (!/BEGIN:VCALENDAR/i.test(text)) {
      throw new IcsFetchError("That link did not return a calendar. Use the calendar's private iCal address, not its web page.");
    }
    return text;
  }
  throw new IcsFetchError("The calendar link redirected too many times.");
}

// One download serves both of a tick's reads. Keyed by a hash so the address is not a map key.
const cache = new Map<string, { at: number; text: Promise<string> }>();
function cachedFeed(url: string, fetcher: IcsGet | undefined): Promise<string> {
  const key = createHash("sha256").update(url).digest("hex");
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.text;
  const text = fetchIcs(url, fetcher);
  cache.set(key, { at: Date.now(), text });
  text.catch(() => cache.delete(key));
  return text;
}

interface Occurrence {
  id: string;
  /** What a one-off event's id was while its start was part of it. */
  formerId?: string;
  uid: string;
  title: string;
  start: string;
  end: string;
  description?: string;
  location?: string;
  meetingUrl: string | null;
  organizer?: { email: string; displayName?: string };
  attendees: { email: string; displayName?: string; responseStatus: CalendarEventResponseStatus }[];
  isAllDay: boolean;
  busy: boolean;
  privateEvent: boolean;
}

const PARTSTAT: Record<string, CalendarEventResponseStatus> = {
  ACCEPTED: "accepted",
  DECLINED: "declined",
  TENTATIVE: "tentative",
  "NEEDS-ACTION": "needsAction",
};

function mailto(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.replace(/^mailto:/i, "").trim();
  return email.includes("@") ? email : null;
}

/** Bare ids must carry no `:`: the sync planner splits on it. */
function occurrenceId(uid: string, recurrenceId: string): string {
  return createHash("sha256").update(`${uid}|${recurrenceId}`).digest("hex").slice(0, 32);
}

function linkOf(component: ICAL.Component): string | null {
  const text = (name: string) => {
    const v = component.getFirstPropertyValue(name);
    return typeof v === "string" ? v : undefined;
  };
  return (
    meetingUrlInText(text("x-google-conference")) ??
    meetingUrlInText(text("url")) ??
    meetingUrlInText(text("location")) ??
    meetingUrlInText(text("description"))
  );
}

// Outlook and Exchange write these as a TZID; some of their feeds do not define them.
const WINDOWS_ZONES: Record<string, string> = {
  "UTC": "Etc/UTC",
  "GMT Standard Time": "Europe/London",
  "Greenwich Standard Time": "Atlantic/Reykjavik",
  "W. Europe Standard Time": "Europe/Berlin",
  "Romance Standard Time": "Europe/Paris",
  "Central Europe Standard Time": "Europe/Budapest",
  "Central European Standard Time": "Europe/Warsaw",
  "E. Europe Standard Time": "Europe/Chisinau",
  "FLE Standard Time": "Europe/Kiev",
  "GTB Standard Time": "Europe/Bucharest",
  "Turkey Standard Time": "Europe/Istanbul",
  "Russian Standard Time": "Europe/Moscow",
  "W. Central Africa Standard Time": "Africa/Lagos",
  "South Africa Standard Time": "Africa/Johannesburg",
  "Namibia Standard Time": "Africa/Windhoek",
  "Egypt Standard Time": "Africa/Cairo",
  "Morocco Standard Time": "Africa/Casablanca",
  "Arabian Standard Time": "Asia/Dubai",
  "Arab Standard Time": "Asia/Riyadh",
  "Israel Standard Time": "Asia/Jerusalem",
  "India Standard Time": "Asia/Kolkata",
  "Pakistan Standard Time": "Asia/Karachi",
  "Singapore Standard Time": "Asia/Singapore",
  "China Standard Time": "Asia/Shanghai",
  "Tokyo Standard Time": "Asia/Tokyo",
  "Korea Standard Time": "Asia/Seoul",
  "AUS Eastern Standard Time": "Australia/Sydney",
  "New Zealand Standard Time": "Pacific/Auckland",
  "Eastern Standard Time": "America/New_York",
  "Central Standard Time": "America/Chicago",
  "Mountain Standard Time": "America/Denver",
  "US Mountain Standard Time": "America/Phoenix",
  "Pacific Standard Time": "America/Los_Angeles",
  "Alaskan Standard Time": "America/Anchorage",
  "Hawaiian Standard Time": "Pacific/Honolulu",
  "Atlantic Standard Time": "America/Halifax",
  "E. South America Standard Time": "America/Sao_Paulo",
  "Argentina Standard Time": "America/Argentina/Buenos_Aires",
  "Central Standard Time (Mexico)": "America/Mexico_City",
};

function validZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** As written, a Windows name, or a path ending in one. */
function ianaZone(tzid: string): string | null {
  const name = tzid.trim().replace(/^"|"$/g, "");
  if (WINDOWS_ZONES[name]) return WINDOWS_ZONES[name];
  if (validZone(name)) return name;
  // Lotus and older Mozilla feeds prefix a path: "/mozilla.org/20050126_1/Europe/London".
  const parts = name.split("/").filter(Boolean);
  for (let i = 1; i < parts.length; i++) {
    const tail = parts.slice(i).join("/");
    if (validZone(tail)) return tail;
  }
  return null;
}

function offsetMinutes(zone: string, ms: number): number {
  return Math.round(zoneOffsetMs(zone, ms) / 60_000);
}

const pad = (n: number) => String(n).padStart(2, "0");
const icsOffset = (m: number) => `${m < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(m) / 60))}${pad(Math.abs(m) % 60)}`;
function icsLocal(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00`;
}

/**
 * For a zone the feed names but never defines: without it ical.js reads the time in this server's zone. Two
 * years back to three ahead.
 */
function synthesizedZone(tzid: string, iana: string, nowMs: number): ICAL.Component {
  const WEEK = 7 * 86_400_000;
  const start = nowMs - 2 * 365 * 86_400_000;
  const end = nowMs + 3 * 365 * 86_400_000;
  let prev = offsetMinutes(iana, start);
  const lines = [
    "BEGIN:VTIMEZONE",
    `TZID:${tzid}`,
    "BEGIN:STANDARD",
    `DTSTART:${icsLocal(start + prev * 60_000)}`,
    `TZOFFSETFROM:${icsOffset(prev)}`,
    `TZOFFSETTO:${icsOffset(prev)}`,
    "END:STANDARD",
  ];
  for (let t = start; t < end; t += WEEK) {
    const next = offsetMinutes(iana, t + WEEK);
    if (next === prev) continue;
    let lo = t;
    let hi = t + WEEK;
    while (hi - lo > 60_000) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (offsetMinutes(iana, mid) === prev) lo = mid;
      else hi = mid;
    }
    const at = Math.ceil(hi / 60_000) * 60_000;
    const kind = next > prev ? "DAYLIGHT" : "STANDARD";
    lines.push(
      `BEGIN:${kind}`,
      `DTSTART:${icsLocal(at + prev * 60_000)}`,
      `TZOFFSETFROM:${icsOffset(prev)}`,
      `TZOFFSETTO:${icsOffset(next)}`,
      `END:${kind}`,
    );
    prev = next;
  }
  lines.push("END:VTIMEZONE");
  return ICAL.Component.fromString(lines.join("\r\n"));
}

/**
 * ical.js keeps one process-wide registry, so every TZID is registered again for each feed: its own
 * definition, or the runtime's, never what another feed left.
 */
function registerZones(root: ICAL.Component, ics: string): void {
  const defined = new Set<string>();
  for (const tz of root.getAllSubcomponents("vtimezone")) {
    try {
      ICAL.TimezoneService.register(tz);
      defined.add(String(tz.getFirstPropertyValue("tzid")));
    } catch {
      /* A malformed zone is synthesized below when its name is known. */
    }
  }
  const named = new Set<string>();
  for (const m of ics.matchAll(/;TZID=("[^"]*"|[^;:\r\n]*)/gi)) named.add(m[1].replace(/^"|"$/g, ""));
  for (const tzid of named) {
    if (defined.has(tzid)) continue;
    const iana = ianaZone(tzid);
    if (iana) ICAL.TimezoneService.register(new ICAL.Timezone(synthesizedZone(tzid, iana, Date.now())), tzid);
    else ICAL.TimezoneService.remove(tzid); // Unknown: floating, as the RFC allows.
  }
}

/** [fromMs, toMs). */
export function occurrencesIn(feed: string, fromMs: number, toMs: number): Occurrence[] {
  // Outlook writes a byte-order mark, which the parser does not skip.
  const ics = feed.replace(/^\uFEFF/, "");
  let root: ICAL.Component;
  try {
    root = new ICAL.Component(ICAL.parse(ics));
  } catch {
    throw new IcsFetchError("The calendar link returned a calendar that could not be read.");
  }
  registerZones(root, ics);
  const masters = new Map<string, ICAL.Event>();
  const exceptions: ICAL.Event[] = [];
  for (const vevent of root.getAllSubcomponents("vevent")) {
    const event = new ICAL.Event(vevent);
    if (!event.uid) continue;
    if (event.isRecurrenceException()) exceptions.push(event);
    else masters.set(event.uid, event);
  }
  for (const ex of exceptions) {
    const master = masters.get(ex.uid);
    if (master) master.relateException(ex);
    else masters.set(`${ex.uid}#${ex.recurrenceId?.toString()}`, ex);
  }

  const out: Occurrence[] = [];
  const push = (item: ICAL.Event, start: ICAL.Time, end: ICAL.Time, recurrenceId: string, formerRecurrenceId?: string) => {
    const component = item.component;
    if (String(component.getFirstPropertyValue("status") ?? "").toUpperCase() === "CANCELLED") return;
    const startMs = start.toJSDate().getTime();
    const endMs = end.toJSDate().getTime();
    if (endMs <= fromMs || startMs >= toMs) return;
    const organizerProp = component.getFirstProperty("organizer");
    const organizerEmail = mailto(organizerProp?.getFirstValue());
    const cls = String(component.getFirstPropertyValue("class") ?? "").toUpperCase();
    out.push({
      id: occurrenceId(item.uid, recurrenceId),
      formerId: formerRecurrenceId === undefined ? undefined : occurrenceId(item.uid, formerRecurrenceId),
      uid: item.uid,
      title: item.summary || "Meeting",
      // An all-day date is a calendar day, not an instant: kept as written so the server's zone cannot move it.
      start: start.isDate ? start.toString() : new Date(startMs).toISOString(),
      end: end.isDate ? end.toString() : new Date(endMs).toISOString(),
      description: item.description || undefined,
      location: item.location || undefined,
      meetingUrl: linkOf(component),
      organizer: organizerEmail
        ? { email: organizerEmail, displayName: (organizerProp?.getParameter("cn") as string | undefined) ?? undefined }
        : undefined,
      attendees: component
        .getAllProperties("attendee")
        .map((p) => ({
          email: mailto(p.getFirstValue()) ?? "",
          displayName: (p.getParameter("cn") as string | undefined) ?? undefined,
          responseStatus: PARTSTAT[String(p.getParameter("partstat") ?? "NEEDS-ACTION").toUpperCase()] ?? "needsAction",
        }))
        .filter((a) => a.email),
      isAllDay: start.isDate,
      busy: String(component.getFirstPropertyValue("transp") ?? "").toUpperCase() !== "TRANSPARENT",
      privateEvent: cls === "PRIVATE" || cls === "CONFIDENTIAL",
    });
  };

  for (const event of masters.values()) {
    if (!event.isRecurring()) {
      const end = event.endDate ?? event.startDate;
      const recurrenceId = event.recurrenceId?.toString();
      // A one-off event is its UID alone: with its start in the id, moving it would read as a new event and lose the
      // owner's "don't record".
      if (recurrenceId) push(event, event.startDate, end, recurrenceId);
      else push(event, event.startDate, end, "", event.startDate.toString());
      continue;
    }
    const it = event.iterator();
    const before = out.length;
    let reachedEnd = false;
    for (let step = 0; step < MAX_STEPS && out.length - before < MAX_OCCURRENCES; step++) {
      const next = it.next();
      if (!next) break;
      if (next.toJSDate().getTime() >= toMs) {
        reachedEnd = true;
        break;
      }
      const details = event.getOccurrenceDetails(next);
      push(details.item, details.startDate, details.endDate, details.recurrenceId.toString());
    }
    // An occurrence moved earlier into the window: the loop stopped at its original time, so it is read from its
    // override.
    if (reachedEnd) {
      for (const ex of Object.values(event.exceptions)) {
        if (ex.recurrenceId.toJSDate().getTime() >= toMs) push(ex, ex.startDate, ex.endDate ?? ex.startDate, ex.recurrenceId.toString());
      }
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

function attendeesOf(o: Occurrence, ownDomain: string, selfEmail: string): CalendarEventAttendee[] {
  const self = selfEmail.toLowerCase();
  return o.attendees.map((a) => ({
    email: a.email,
    displayName: a.displayName,
    responseStatus: a.responseStatus,
    self: a.email.toLowerCase() === self,
    isOrgMember: isOrgEmail(a.email, ownDomain),
  }));
}

/** Only timed events with a meeting link. */
export async function listUpcomingMeetEventsIcs(
  url: string,
  ownDomain: string,
  selfEmail: string,
  opts: ListUpcomingMeetEventsOptions = {},
  fetcher?: IcsGet,
): Promise<ListUpcomingMeetEventsResult> {
  const now = Date.now();
  const lookbehindDays = opts.lookbehindDays ?? 0;
  const from = lookbehindDays > 0 ? now - lookbehindDays * 86_400_000 : now - 60_000;
  const to = now + (opts.lookaheadDays ?? 7) * 86_400_000;
  const self = selfEmail.toLowerCase();
  const events: UpcomingEvent[] = [];
  const all: CalendarEvent[] = [];
  for (const o of occurrencesIn(await cachedFeed(url, fetcher), from, to)) {
    all.push(calendarEventOf(o, ownDomain, selfEmail));
    if (o.isAllDay || !o.meetingUrl) continue;
    const attendees = attendeesOf(o, ownDomain, selfEmail);
    events.push({
      id: o.id,
      ...(o.formerId ? { formerId: o.formerId } : {}),
      title: o.title,
      meetingUrl: o.meetingUrl,
      start: o.start,
      end: o.end,
      status: "confirmed",
      organizer: o.organizer ? { email: o.organizer.email, self: o.organizer.email.toLowerCase() === self } : undefined,
      hasExternalGuest: attendees.some((a) => !a.isOrgMember),
      attendees,
      organizerPrivate: o.privateEvent,
    });
  }
  // The whole feed is read every time, so a missing event really is gone.
  return { events, all, truncated: false };
}

/** With or without a meeting link. */
export async function listAllUpcomingEventsIcs(
  url: string,
  ownDomain: string,
  selfEmail: string,
  opts: ListAllUpcomingEventsOptions,
  fetcher?: IcsGet,
): Promise<CalendarEvent[]> {
  return occurrencesIn(await cachedFeed(url, fetcher), Date.parse(opts.fromISO), Date.parse(opts.toISO)).map((o) => calendarEventOf(o, ownDomain, selfEmail));
}

function calendarEventOf(o: Occurrence, ownDomain: string, selfEmail: string): CalendarEvent {
  return {
    id: o.id,
    iCalUID: o.uid,
    title: o.title,
    start: o.isAllDay ? o.start.slice(0, 10) : o.start,
    end: o.isAllDay ? o.end.slice(0, 10) : o.end,
    htmlLink: "",
    description: o.description,
    location: o.location,
    organizer: {
      email: o.organizer?.email ?? "",
      displayName: o.organizer?.displayName,
      self: !!o.organizer && o.organizer.email.toLowerCase() === selfEmail.toLowerCase(),
    },
    attendees: attendeesOf(o, ownDomain, selfEmail),
    meetingUrl: o.meetingUrl ?? undefined,
    isAllDay: o.isAllDay,
    status: "confirmed",
    busy: o.busy,
    private: o.privateEvent,
  };
}
