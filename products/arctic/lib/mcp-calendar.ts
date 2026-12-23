import "server-only";
import { withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import { BOOKING_LIMITS, DEFAULT_HOURS, isTimeZone, openSlots, parseWeeklyHours } from "./booking-slots";
import { ownBusy, ownSchedule } from "./calendar-events";
import { syncCalendarNowRoute } from "./calendar-handlers";
import { providerConfigured } from "./calendar-provider";
import { appBase } from "./deployment";
import type { McpToolset } from "./mcp-server";
import { errorResult, fromRoute, jsonResult, readMyCalendar, sessionOf, type Handler } from "./mcp-kit";
import { CALENDAR_PROVIDER_META, CALENDAR_PROVIDERS, type OAuthCalendarProvider } from "./types";

/**
 * The caller's own calendar only. Connecting is a consent screen in the person's browser, so connect_calendar
 * answers with the address that starts it.
 */

const connectCalendarTool: Handler = async (ctx, args) => {
  const provider = typeof args.provider === "string" ? args.provider : "";
  if (provider === "ics") {
    // A private iCal address is a secret, so it never passes through a tool: the person pastes it on Settings,
    // Calendar.
    return jsonResult({
      provider: "ics",
      url: `${appBase()}/settings/calendar`,
      message:
        "A private iCal address is a secret, so a person pastes it themselves: send them this address (Settings → " +
        "Calendar, signed in to Arctic). get_settings → myCalendar shows when it is connected.",
    });
  }
  if (!(CALENDAR_PROVIDERS as readonly string[]).includes(provider)) {
    return errorResult(`provider must be one of: ${[...CALENDAR_PROVIDERS, "ics"].join(", ")}.`);
  }
  const oauth = provider as OAuthCalendarProvider;
  if (!providerConfigured(oauth)) {
    return errorResult(
      `${CALENDAR_PROVIDER_META[oauth].label} sign-in is not configured on this install, so it cannot be ` +
        "connected. Retrying will not help; a private iCal address (provider ics) still works.",
    );
  }
  const purpose = args.purpose === "booking" ? args.purpose : null;
  const base = appBase();
  const query = new URLSearchParams({ provider: oauth, ...(purpose ? { extras: purpose } : {}) });
  const url = `${base}/api/calendar/connect?${query}`;
  return jsonResult({
    provider: oauth,
    url,
    message:
      `Send the person this address to open while signed in to Arctic: it starts ${CALENDAR_PROVIDER_META[oauth].label}'s ` +
      "consent screen for their own calendar, and brings them back to Arctic when it is done. Nothing is " +
      "connected until they finish it; get_settings → myCalendar shows when it is.",
  });
};

const syncCalendarNowTool: Handler = async (ctx) => fromRoute(await syncCalendarNowRoute(sessionOf(ctx)));

const DAY = 86_400_000;
/** How far the sync keeps a calendar (lib/sync.ts): past it a window would read as an empty week. */
const KEPT = { back: 90 * DAY, ahead: 60 * DAY };
export const NO_CALENDAR = "You have no calendar connected to Arctic, so there is nothing to read. connect_calendar gives the address that connects one.";

/** A string is the sentence that says what is wrong. */
function windowOf(args: Record<string, unknown>, fallbackDays: number): { from: number; to: number } | string {
  const now = Date.now();
  const from = args.from === undefined ? now : Date.parse(String(args.from));
  const to = args.to === undefined ? from + fallbackDays * DAY : Date.parse(String(args.to));
  if (!Number.isFinite(from) || !Number.isFinite(to)) return "from and to are ISO 8601 times, such as 2027-01-12T09:00:00Z.";
  if (to <= from) return "to must be after from.";
  if (from < now - KEPT.back - DAY || to > now + KEPT.ahead + DAY) return "Arctic keeps your calendar from 90 days back to 60 days ahead. Ask inside that.";
  return { from, to };
}

const listMyEventsTool: Handler = async (ctx, args) => {
  const window = windowOf(args, 7);
  if (typeof window === "string") return errorResult(window);
  const calendar = await readMyCalendar(ctx);
  if (!calendar.ok) return errorResult(calendar.error);
  if (!calendar.connection) return errorResult(NO_CALENDAR);
  const guest = typeof args.guest === "string" ? args.guest.trim().toLowerCase() : "";
  const limit = typeof args.limit === "number" ? Math.min(Math.max(1, Math.floor(args.limit)), 200) : 50;
  const found = (await ownSchedule(ctx.userId)).filter(
    (e) => Date.parse(e.end) > window.from && Date.parse(e.start) < window.to && (!guest || e.guests.some((g) => g.email.toLowerCase() === guest)),
  );
  return withUntrustedNote(
    jsonResult({
      events: found.slice(0, limit).map((e) => ({
        event_id: e.id,
        title: e.title,
        start: e.start,
        end: e.end,
        all_day: e.isAllDay,
        private: e.private,
        yours_to_change: e.mine,
        location: e.location ?? null,
        meeting_url: e.meetingUrl ?? null,
        guests: e.guests.map((g) => (g.name === g.email ? g.email : `${g.name} <${g.email}>`)),
        url: e.href ?? null,
      })),
      more: Math.max(0, found.length - limit),
      ...freshness(calendar.connection),
    }),
  );
};

/** Says so when the connection has died. */
const freshness = (c: { lastSyncedAt?: string | null; needsReconnectAt?: string | null }) => ({
  read_at: c.lastSyncedAt ?? null,
  ...(c.needsReconnectAt ? { warning: "This calendar stopped syncing and may be out of date. Its person reconnects it on Settings, Calendar." } : {}),
});

const findFreeTimeTool: Handler = async (ctx, args) => {
  const window = windowOf(args, 7);
  if (typeof window === "string") return errorResult(window);
  const { min, max } = BOOKING_LIMITS.durationMin;
  const minutes = args.minutes === undefined ? 30 : args.minutes;
  if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < min || minutes > max) return errorResult(`minutes is a whole number from ${min} to ${max}.`);
  if (!isTimeZone(args.time_zone)) return errorResult("time_zone is the person's zone as an IANA name, such as Europe/Paris. Ask them if you do not know it.");
  const zone = args.time_zone;
  const hours = args.hours === undefined ? DEFAULT_HOURS : parseWeeklyHours(args.hours);
  if (!hours) return errorResult('hours names every day, mon to sun, each a list of ["09:00","17:00"] stretches in order; an empty list is a day off.');
  const calendar = await readMyCalendar(ctx);
  if (!calendar.ok) return errorResult(calendar.error);
  if (!calendar.connection) return errorResult(NO_CALENDAR);
  const rules = { durationMin: minutes, timeZone: zone, hours, bufferMin: 0, noticeMin: 0, horizonDays: BOOKING_LIMITS.horizonDays.max };
  const starts = openSlots(rules, await ownBusy(ctx.userId, window.from, window.to + minutes * 60_000, zone), Date.now(), { from: window.from, to: window.to - minutes * 60_000 });
  return jsonResult({
    minutes,
    time_zone: zone,
    free_starts: starts.slice(0, 100).map((s) => new Date(s).toISOString()),
    more: Math.max(0, starts.length - 100),
    ...freshness(calendar.connection),
  });
};

const WINDOW = {
  from: { type: "string", description: "Start of the window, ISO 8601 (default now)" },
  to: { type: "string", description: "End of the window, ISO 8601 (default 7 days after from)" },
};
const READS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const calendarToolset: McpToolset = [
  {
    def: {
      name: "list_my_events",
      title: "List my calendar events",
      annotations: READS,
      description:
        "What is on YOUR own calendar (Google, Outlook or a calendar link), soonest first: every event, with or " +
        "without a video link, all-day ones included, from 90 days back to 60 ahead. Only ever yours. Events you " +
        "declined are left out. For notes, recordings and what was said, use list_meetings.",
      inputSchema: {
        type: "object",
        properties: {
          ...WINDOW,
          guest: { type: "string", description: "Only events this email address is invited to" },
          limit: { type: "integer", description: "How many (default 50, at most 200)" },
        },
      },
    },
    handler: listMyEventsTool,
  },
  {
    def: {
      name: "find_free_time",
      title: "Find free time in my calendar",
      annotations: READS,
      description:
        "When YOU are free for a meeting of a given length, inside your working hours: the start times, soonest " +
        "first, in UTC. Reads your own calendar only; it cannot see a colleague's. Books nothing.",
      inputSchema: {
        type: "object",
        properties: {
          ...WINDOW,
          minutes: { type: "integer", description: "How long the meeting is (default 30)" },
          time_zone: { type: "string", description: "Your time zone, an IANA name such as Europe/Paris" },
          hours: { type: "object", description: 'Working hours by day, {"mon":[["09:00","17:00"]],…,"sun":[]} (default Monday to Friday, 9 to 5)' },
        },
        required: ["time_zone"],
      },
    },
    handler: findFreeTimeTool,
  },
  {
    def: {
      name: "connect_calendar",
      title: "Connect my calendar",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Connect YOUR calendar so the notetaker can join its meetings and booking links can see your free time. " +
        "For google or microsoft it returns the address that starts the provider's consent screen, which the " +
        "person opens in their browser while signed in (nothing is connected until they finish); purpose " +
        "'booking' also asks to write events (booking links, and add_event, change_event and cancel_event). For ics it " +
        "returns the settings page where the person pastes their private iCal address (a secret, never a tool " +
        "argument). A new connection replaces the one you had.",
      inputSchema: {
        type: "object",
        properties: {
          provider: {
            type: "string",
            enum: [...CALENDAR_PROVIDERS, "ics"],
            description: "google or microsoft (a consent screen), or ics (a private iCal address the person pastes in Settings)",
          },
          purpose: {
            type: "string",
            enum: ["booking"],
            description: "Extra access to ask for: booking (write events for booking links)",
          },
        },
        required: ["provider"],
      },
    },
    handler: connectCalendarTool,
  },
  {
    def: {
      name: "sync_calendar_now",
      title: "Sync my calendar now",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description:
        "The Sync button: read YOUR calendar now instead of waiting for the next sweep, importing new and moved " +
        "meetings, dropping cancelled ones, and sending the notetaker where your auto-join rule says. " +
        "Returns how many meetings were created, " +
        "updated, cancelled and dispatched. With no calendar connected it says so (connect_calendar).",
      inputSchema: { type: "object", properties: {} },
    },
    handler: syncCalendarNowTool,
  },
];
