import "server-only";
import { randomUUID } from "node:crypto";
import { isEmailAddress } from "@codefox/shared/email/address.ts";
import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { forgetCalendar } from "./booking";
import { BOOKING_NOT_OFFERED, bookingBlocker, bookingLinksOffered, cancelBookedEvent, changeOwnedEvent, createBookedEvent, readOwnedEvent } from "./calendar-booking";
import { withAccessToken } from "./calendar-provider";
import { CalendarNeedsReconnectError } from "./calendar-shared";
import { getDb, type CalendarConnection } from "./db";
import { NO_CALENDAR } from "./mcp-calendar";
import { errorResult, jsonResult, readMyCalendar, type Handler } from "./mcp-kit";
import type { McpToolResult, McpToolset } from "./mcp-server";
import type { McpAuthCtx } from "./mcp-suite-token";
import { kickCalendar } from "./sync";

/**
 * Only an event the person made is theirs to change, and that is asked of the calendar itself, never of what
 * the sync kept. The provider mails the guests, so a call that has any waits for the person in the gateway
 * (Admin's suite-mcp/outside.ts).
 */

const MINUTE = 60_000;
const YEAR = 366 * 86_400_000;
const LIMITS = { title: 300, text: 4_000, location: 300, guests: 50, minutes: 24 * 60 };

const BLOCKED: Record<NonNullable<ReturnType<typeof bookingBlocker>>, string> = {
  no_calendar: NO_CALENDAR,
  ics: "Your calendar is connected by its private address, which can only be read. Connect Google or Microsoft (connect_calendar) to change it.",
  org_calendar: "Your calendar is connected by your organization, which can only read it. connect_calendar with purpose 'booking' lets you change it.",
  needs_reconnect: "Your calendar stopped syncing. connect_calendar with purpose 'booking' gives the address that reconnects it.",
  needs_consent: "Arctic may read your calendar but not change it. connect_calendar with purpose 'booking' gives the address where you allow it.",
};

/** A string is the sentence that says what to do first. */
async function writable(ctx: McpAuthCtx): Promise<CalendarConnection | string> {
  if (!bookingLinksOffered()) return BOOKING_NOT_OFFERED.replace("Booking links need", "Changing a calendar needs");
  const read = await readMyCalendar(ctx);
  if (!read.ok) return read.error;
  const blocker = bookingBlocker(read.connection);
  return blocker ? BLOCKED[blocker] : read.connection!;
}

/** A provider that did not answer may have done it, and the answer says so. */
async function write(ctx: McpAuthCtx, run: () => Promise<McpToolResult>): Promise<McpToolResult> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof CalendarNeedsReconnectError) return errorResult(BLOCKED.needs_reconnect);
    if (!(err instanceof ProviderApiError)) throw err;
    const unsure = err.status === 0 || err.kind === "transient";
    return errorResult(
      unsure
        ? "The calendar did not answer, so this may or may not have happened. Look with list_my_events in a minute before trying again."
        : "The calendar refused this, and nothing was changed.",
    );
  } finally {
    forgetCalendar(ctx.userId);
    kickCalendar(ctx.userId);
  }
}

const line = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

function minutesOf(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 5 && v <= LIMITS.minutes ? v : null;
}

/** Ahead of now, with its zone said, within a year. */
function startOf(v: unknown): number | string {
  const at = typeof v === "string" && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(v) ? Date.parse(v) : NaN;
  if (!Number.isFinite(at)) return "start is an ISO 8601 time with its offset, such as 2027-01-12T09:00:00+01:00.";
  if (at < Date.now() - 5 * MINUTE) return "start is in the past.";
  return at > Date.now() + YEAR ? "start is more than a year away." : at;
}

const addEventTool: Handler = async (ctx, args) => {
  const title = line(args.title);
  if (!title || title.length > LIMITS.title) return errorResult(`title is 1 to ${LIMITS.title} characters.`);
  const start = startOf(args.start);
  if (typeof start === "string") return errorResult(start);
  const minutes = args.minutes === undefined ? 30 : minutesOf(args.minutes);
  if (minutes === null) return errorResult(`minutes is a whole number from 5 to ${LIMITS.minutes}.`);
  const guests = args.guests === undefined ? [] : args.guests;
  if (!Array.isArray(guests) || guests.length > LIMITS.guests || !guests.every((g): g is string => typeof g === "string" && isEmailAddress(g.trim()))) {
    return errorResult(`guests is a list of up to ${LIMITS.guests} email addresses.`);
  }
  const description = typeof args.description === "string" ? args.description.trim() : "";
  const location = line(args.location);
  if (description.length > LIMITS.text || location.length > LIMITS.location) return errorResult(`description is at most ${LIMITS.text} characters and location ${LIMITS.location}.`);
  const conn = await writable(ctx);
  if (typeof conn === "string") return errorResult(conn);
  const invited = [...new Set(guests.map((g) => g.trim().toLowerCase()))];
  return write(ctx, async () => {
    const made = await withAccessToken(conn, (token) =>
      createBookedEvent(conn, token, {
        bookingId: randomUUID().replaceAll("-", ""),
        title,
        description,
        startISO: new Date(start).toISOString(),
        endISO: new Date(start + minutes * MINUTE).toISOString(),
        guests: invited.map((email) => ({ email })),
        ...(location ? { location } : {}),
        // A video link when somebody is to join, unless told otherwise.
        video: typeof args.video === "boolean" ? args.video : invited.length > 0,
      }),
    );
    return jsonResult({ event_id: made.eventId, start: new Date(start).toISOString(), minutes, meeting_url: made.meetingUrl, invited });
  });
};

/** A string is the sentence that says why it is not theirs to change. */
async function theirs(conn: CalendarConnection, token: string, userId: string, eventId: string) {
  const event = await readOwnedEvent(conn, token, eventId);
  if (!event) return "That event is not in your calendar any more. list_my_events has the ids.";
  if (!event.theirs) return "Somebody else made that event, so only they can move or cancel it.";
  const db = getDb();
  const [booked] = db ? await db<{ id: string }[]>`select id from bookings where user_id = ${userId} and event_id = ${eventId} and status = 'confirmed'` : [];
  return { event, bookingId: booked?.id ?? null };
}

const changeEventTool: Handler = async (ctx, args) => {
  const eventId = line(args.event_id);
  if (!eventId) return errorResult("event_id is required: list_my_events has it.");
  const title = args.title === undefined ? undefined : line(args.title);
  if (title !== undefined && (!title || title.length > LIMITS.title)) return errorResult(`title is 1 to ${LIMITS.title} characters.`);
  const location = args.location === undefined ? undefined : line(args.location);
  if (location !== undefined && location.length > LIMITS.location) return errorResult(`location is at most ${LIMITS.location} characters.`);
  const start = args.start === undefined ? undefined : startOf(args.start);
  if (typeof start === "string") return errorResult(start);
  const minutes = args.minutes === undefined ? undefined : minutesOf(args.minutes);
  if (minutes === null) return errorResult(`minutes is a whole number from 5 to ${LIMITS.minutes}.`);
  if (title === undefined && location === undefined && start === undefined && minutes === undefined) return errorResult("Say what to change: title, start, minutes or location.");
  const conn = await writable(ctx);
  if (typeof conn === "string") return errorResult(conn);
  return write(ctx, () =>
    withAccessToken(conn, async (token) => {
      const found = await theirs(conn, token, ctx.userId, eventId);
      if (typeof found === "string") return errorResult(found);
      const { event } = found;
      const moves = start !== undefined || minutes !== undefined;
      if (moves && event.isAllDay) return errorResult("That is an all-day event, which this cannot move. Change it in the calendar itself.");
      const from = start ?? Date.parse(event.startISO);
      const to = from + (minutes !== undefined ? minutes * MINUTE : Date.parse(event.endISO) - Date.parse(event.startISO));
      await changeOwnedEvent(conn, token, eventId, {
        title,
        location,
        ...(moves ? { startISO: new Date(from).toISOString(), endISO: new Date(to).toISOString() } : {}),
      });
      return jsonResult({ event_id: eventId, title: title ?? event.title, start: moves ? new Date(from).toISOString() : event.startISO, end: moves ? new Date(to).toISOString() : event.endISO });
    }),
  );
};

const cancelEventTool: Handler = async (ctx, args) => {
  const eventId = line(args.event_id);
  if (!eventId) return errorResult("event_id is required: list_my_events has it.");
  const message = typeof args.message === "string" ? args.message.trim().slice(0, LIMITS.text) : "";
  const conn = await writable(ctx);
  if (typeof conn === "string") return errorResult(conn);
  return write(ctx, () =>
    withAccessToken(conn, async (token) => {
      const found = await theirs(conn, token, ctx.userId, eventId);
      if (typeof found === "string") return errorResult(found);
      if (found.bookingId) return errorResult(`A guest booked that meeting through a booking link. Cancel it with cancel_booking, booking_id ${found.bookingId}, so the booking ends with it.`);
      await cancelBookedEvent(conn, token, eventId, message);
      return jsonResult({ event_id: eventId, cancelled: true, title: found.event.title });
    }),
  );
};

const hints = (over: Partial<Record<"destructiveHint" | "idempotentHint", boolean>>) => ({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, ...over });
const EVENT_ID = { type: "string", description: "The event, from list_my_events" };

export const calendarWriteToolset: McpToolset = [
  {
    def: {
      name: "add_event",
      title: "Add an event to my calendar",
      annotations: hints({}),
      description:
        "Put an event in YOUR own Google or Outlook calendar. With guests, the calendar mails each of them an " +
        "invitation from you, and it gets a video link unless video is false. find_free_time says when you are free; " +
        "this does not check. Needs permission to change your calendar (connect_calendar, purpose 'booking').",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "What it is called" },
          start: { type: "string", description: "When it starts, ISO 8601 with its offset (2027-01-12T09:00:00+01:00)" },
          minutes: { type: "integer", description: "How long it is (default 30)" },
          guests: { type: "array", items: { type: "string" }, description: "Email addresses to invite" },
          description: { type: "string", description: "Text the guests read too" },
          location: { type: "string", description: "Where it is" },
          video: { type: "boolean", description: "Make a video link (default: only when there are guests)" },
        },
        required: ["title", "start"],
      },
    },
    handler: addEventTool,
  },
  {
    def: {
      name: "change_event",
      title: "Move or change an event of mine",
      annotations: hints({ destructiveHint: true, idempotentHint: true }),
      description:
        "Move an event YOU made to another time, or change its title, length or place. Whoever is invited is told by " +
        "the calendar. Of a repeating event, only the one you name changes. Moving keeps its length unless minutes is given.",
      inputSchema: {
        type: "object",
        properties: {
          event_id: EVENT_ID,
          start: { type: "string", description: "The new start, ISO 8601 with its offset" },
          minutes: { type: "integer", description: "The new length" },
          title: { type: "string", description: "The new title" },
          location: { type: "string", description: "The new place" },
        },
        required: ["event_id"],
      },
    },
    handler: changeEventTool,
  },
  {
    def: {
      name: "cancel_event",
      title: "Cancel an event of mine",
      annotations: hints({ destructiveHint: true, idempotentHint: true }),
      description:
        "Take an event YOU made out of your calendar. Whoever is invited is told by the calendar. Of a repeating " +
        "event, only the one you name goes. For a meeting a guest booked with you, use cancel_booking.",
      inputSchema: {
        type: "object",
        properties: { event_id: EVENT_ID, message: { type: "string", description: "A line for the guests (Outlook only; Google sends its own)" } },
        required: ["event_id"],
      },
    },
    handler: cancelEventTool,
  },
];
