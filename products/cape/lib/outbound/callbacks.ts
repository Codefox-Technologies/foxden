/**
 * Plan 03 P5: callbacks for me or the team — the parts both sides share. Client-safe: no server imports (the console's
 * picker and the engine read the same limits, zones and words, so they cannot disagree about a booking).
 *
 * **A callback is booked in the callee's own time.** Their zone comes from their number's country — a South African
 * number is Africa/Johannesburg — and, where the country spans several zones (the US, Canada, Australia …) or is not
 * in the table, from the line's own calendar zone, and the picker says which it used. The engine works out the zone
 * (`lib/engine/callbacks.ts`, from the number's country); the picker only shows it and converts what the agent picks.
 *
 * **A requested time is evidence, and only inside its slot.** When the callee asked for the time ("They asked for this
 * time"), dialling the callback carries `requested-time` evidence, and the SA sales-hours profile is waived for a sales
 * call only from `REQUESTED_SLOT_BEFORE_MINUTES` before the time they asked for until `REQUESTED_SLOT_AFTER_MINUTES`
 * after it (stage 3c review M1: never outside the callee's own slot). The line's own hours always apply.
 */

/** How far ahead a callback may be booked. Four weeks keeps a "Returning a call" callback inside its 30-day basis. */
export const CALLBACK_MAX_DAYS = 28;
/** The earliest a callback may be booked for, from now: a minute, so the sweep can mark it due on time. */
export const CALLBACK_MIN_LEAD_SECONDS = 60;
/** The callee's requested slot: from 5 minutes before the time they asked for … */
export const REQUESTED_SLOT_BEFORE_MINUTES = 5;
/** … until 30 minutes after it (late is likelier than early: callbacks become due at the time, and agents are busy). */
export const REQUESTED_SLOT_AFTER_MINUTES = 30;

export type CallbackOwner = { kind: "user"; userId: string; name: string } | { kind: "team" };
/** One open callback as `GET /api/callbacks` and `GET /api/lead/callbacks` send it. */
export type CallbackRow = {
  id: string;
  state: "pending" | "due" | "dialled";
  /** When it is due (UTC ISO), and the callee's zone the time was booked in. */
  dueAt: string;
  zone: string;
  zoneSource: "number" | "line";
  owner: CallbackOwner;
  /** A personal callback of the signed-in user. */
  mine: boolean;
  /** The number to call, formatted for display, and as E.164. */
  callerNumber: string;
  e164: string;
  /** The line it is called from, and its client. */
  numberLabel: string | null;
  clientLabel: string;
  purpose: "reply" | "service" | "sales";
  /** The callee asked for this time (`requested-time` evidence when it is dialled). */
  requested: boolean;
  note: string | null;
  createdBy: { userId: string; name: string };
  createdAt: string;
  /** Who is calling it now (state `dialled`). */
  takenBy: { userId: string; name: string } | null;
  /** The call it was booked on (its caller history). */
  interactionId: string;
  /** How many times it has been dialled already. */
  attempts: number;
};

/** A callback booked at wrap-up (`POST /api/agent/wrapup` `callback`). */
export type CallbackBooking = { dueAt: string; owner: "me" | "team"; requested: boolean };
export type CallbackBookingRefusal = "past" | "too_far" | "line_closed" | "no_line_hours" | "sales_hours" | "no_number" | "outcome";

/** Why a callback could not be booked, in the agent's words. */
export const BOOKING_WORDS: Record<CallbackBookingRefusal, string> = {
  past: "That time has passed. Pick a time at least a minute from now.",
  too_far: `Callbacks can be booked up to ${CALLBACK_MAX_DAYS} days ahead.`,
  line_closed: "The line is closed then. Pick a time in its business hours.",
  no_line_hours: "This line has no business hours set yet, so no callback can be booked. A manager sets them in Settings → Hours; until then, save the wrap-up without a callback.",
  sales_hours: "Sales calls can’t be made then (Monday to Friday 08:00–20:00, Saturday 09:00–13:00). Pick a time inside those hours, or, if they asked for this time, tick “They asked for this time”.",
  no_number: "This caller’s number wasn’t presented, so there’s nothing to call back.",
  outcome: "A callback is booked with “Call back later” (or “Follow up” on a call in).",
};

/** Why a callback could not be dialled (`POST /api/callbacks/[id]/call`'s own 409 codes), in the agent's words. */
export function callbackRefusalText(code: string | undefined, takenBy?: string | null): string | null {
  if (code === "not_yours") return "This is another agent’s personal callback.";
  if (code === "already_taken") return `${takenBy || "Another agent"} is already calling this callback.`;
  if (code === "not_due") return "This callback isn’t due yet.";
  if (code === "closed") return "This callback has already been done.";
  return null;
}

/**
 * A country's one time zone, for the countries a Cape line is likely to call. Countries that span several zones are
 * deliberately absent: the line's zone is used instead, and said.
 */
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

/** The callee's zone: their country's, else the line's. */
export function calleeZone(country: string | null, lineZone: string): { zone: string; source: "number" | "line" } {
  const zone = country ? COUNTRY_ZONES[country] : undefined;
  return zone ? { zone, source: "number" } : { zone: lineZone, source: "line" };
}

/** An instant's wall-clock date and time in a zone: `{ date: "2026-10-12", time: "15:00" }`. */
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
/**
 * A wall-clock date and time in a zone, as the instant it names. A time that does not exist (the hour a clock skips
 * forward) is read as that many minutes past the change. Null when the input is not a date and an `HH:MM` time.
 */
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
/** The zone's short name at an instant ("SAST", "GMT+2", "BST"), for the picker's "their time". */
export function zoneShortName(zone: string, at = new Date()): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone, timeZoneName: "short" }).formatToParts(at).find(p => p.type === "timeZoneName")?.value ?? zone;
}
