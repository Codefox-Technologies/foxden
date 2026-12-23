/**
 * Client-safe: the picker and the engine read the same limits and zones, so they cannot disagree about a booking. A
 * requested time is evidence only inside its slot: the SA sales hours are waived there and nowhere else, and the
 * line's own hours always apply.
 */

/** How far ahead a callback may be booked. Four weeks keeps a "Returning a call" callback inside its 30-day basis. */
export const CALLBACK_MAX_DAYS = 28;
/** The earliest a callback may be booked for, from now: a minute, so the sweep can mark it due on time. */
export const CALLBACK_MIN_LEAD_SECONDS = 60;
export const REQUESTED_SLOT_BEFORE_MINUTES = 5;
export const REQUESTED_SLOT_AFTER_MINUTES = 30;

type CallbackOwner = { kind: "user"; userId: string; name: string } | { kind: "team" };
export type CallbackRow = {
  id: string;
  state: "pending" | "due" | "dialled" | "closed";
  dueAt: string;
  zone: string;
  zoneSource: "number" | "line";
  owner: CallbackOwner;
  mine: boolean;
  callerNumber: string;
  e164: string;
  numberLabel: string | null;
  clientLabel: string;
  /** Absent from older payloads. */
  clientId?: string;
  savedContact?: { id: string; name: string; company: string | null; clientId: string } | null;
  purpose: "reply" | "service" | "sales";
  requested: boolean;
  note: string | null;
  createdBy: { userId: string; name: string };
  createdAt: string;
  takenBy: { userId: string; name: string } | null;
  interactionId: string;
  attempts: number;
  closedAt?: string | null;
  closedBy?: { userId: string; name: string } | null;
  closeReason?: "done" | "called" | "replaced" | null;
};

export type CallbackBooking = { dueAt: string; owner: "me" | "team"; requested: boolean };
export type CallbackBookingRefusal = "past" | "too_far" | "line_closed" | "no_line_hours" | "sales_hours" | "no_number" | "outcome";

export const BOOKING_WORDS: Record<CallbackBookingRefusal, string> = {
  past: "That time has passed. Pick a time at least a minute from now.",
  too_far: `Callbacks can be booked up to ${CALLBACK_MAX_DAYS} days ahead.`,
  line_closed: "The line is closed then. Pick a time in its business hours.",
  no_line_hours: "This line has no business hours set yet, so no callback can be booked. A manager sets them in Settings → Opening hours; until then, save the notes and outcome without a callback.",
  sales_hours: "Sales calls can’t be made then (Monday to Friday 08:00–20:00, Saturday 09:00–13:00). Pick a time inside those hours, or, if they asked for this time, tick “They asked for this time”.",
  no_number: "This caller’s number wasn’t presented, so there’s nothing to call back.",
  outcome: "A callback is booked with “Call back later” (or “Follow up” on a call in).",
};

export function callbackRefusalText(code: string | undefined, takenBy?: string | null): string | null {
  if (code === "not_yours") return "This is another agent’s personal callback.";
  if (code === "already_taken") return `${takenBy || "Another agent"} is already calling this callback.`;
  if (code === "not_due") return "This callback isn’t due yet.";
  if (code === "closed") return "This callback has already been done.";
  return null;
}

/** Countries that span several zones are deliberately absent: the line's zone is used instead, and said. */
export const COUNTRY_ZONES: Record<string, string> = {
  ZA: "Africa/Johannesburg", NA: "Africa/Windhoek", BW: "Africa/Gaborone", ZW: "Africa/Harare", ZM: "Africa/Lusaka", MZ: "Africa/Maputo",
  LS: "Africa/Maseru", SZ: "Africa/Mbabane", MW: "Africa/Blantyre", KE: "Africa/Nairobi", TZ: "Africa/Dar_es_Salaam", UG: "Africa/Kampala",
  NG: "Africa/Lagos", GH: "Africa/Accra", EG: "Africa/Cairo", MU: "Indian/Mauritius",
  GB: "Europe/London", IE: "Europe/Dublin", NL: "Europe/Amsterdam", BE: "Europe/Brussels", DE: "Europe/Berlin", FR: "Europe/Paris",
  CH: "Europe/Zurich", AT: "Europe/Vienna", IT: "Europe/Rome", SE: "Europe/Stockholm", DK: "Europe/Copenhagen", NO: "Europe/Oslo",
  PL: "Europe/Warsaw", GR: "Europe/Athens",
  AE: "Asia/Dubai", SA: "Asia/Riyadh", QA: "Asia/Qatar", IL: "Asia/Jerusalem", IN: "Asia/Kolkata", SG: "Asia/Singapore",
  HK: "Asia/Hong_Kong", JP: "Asia/Tokyo",
};

export function calleeZone(country: string | null, lineZone: string): { zone: string; source: "number" | "line" } {
  const zone = country ? COUNTRY_ZONES[country] : undefined;
  return zone ? { zone, source: "number" } : { zone: lineZone, source: "line" };
}

export function zonedParts(at: Date, zone: string): { date: string; time: string } {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit" }).formatToParts(at).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
/** The zone's offset from UTC at an instant, in ms. */
function offsetAt(at: number, zone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(at)).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(at / 1000) * 1000;
}
/** A time that does not exist (the hour a clock skips forward) is read as that many minutes past the change. */
export function zonedToUtc(date: string, time: string, zone: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date), t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!d || !t) return null;
  const wall = Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2]);
  if (Number.isNaN(wall) || new Date(wall).getUTCDate() !== +d[3]) return null;
  const offset = offsetAt(wall - offsetAt(wall, zone), zone);
  const actual = offsetAt(wall - offset, zone);
  // In a skipped hour the two readings disagree; the smaller offset puts the time just past the change.
  return new Date(wall - (actual === offset ? offset : Math.min(offset, actual)));
}
