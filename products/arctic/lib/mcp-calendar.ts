import "server-only";
import { calendarEventsRoute, importPhotosRoute, syncCalendarNowRoute } from "./calendar-handlers";
import { providerConfigured } from "./calendar-provider";
import { appBase } from "./deployment";
import type { McpToolset } from "./mcp-server";
import { errorResult, fromRoute, jsonResult, routeRequest, sessionOf, type Handler } from "./mcp-kit";
import { CALENDAR_PROVIDER_META, CALENDAR_PROVIDERS, type OAuthCalendarProvider } from "./types";

/**
 * Your calendar over MCP: connect it, read its events, sync it now, and bring
 * teammates' photos in from its directory. Each is the caller's own calendar,
 * as on the screen, through the route's own rules (lib/calendar-handlers.ts).
 *
 * Connecting Google or Microsoft is a consent screen in the person's browser:
 * connect_calendar answers with the address that starts it, and the person
 * opens it signed in; the provider's redirect back (`/api/calendar/callback`)
 * is the browser's. A private iCal address is a secret, so the person pastes
 * it on Settings → Calendar connection themselves; no tool takes it. The rules and disconnect are in lib/mcp-settings.ts and lib/mcp-tools.ts.
 */

const connectCalendarTool: Handler = async (ctx, args) => {
  const provider = typeof args.provider === "string" ? args.provider : "";
  if (provider === "ics") {
    // A private iCal address is a secret (anyone holding it reads the calendar), so it never passes through a
    // tool: the person pastes it on Settings → Calendar connection, which test-reads it before storing it.
    return jsonResult({
      provider: "ics",
      url: `${appBase()}/settings/calendar`,
      message:
        "A private iCal address is a secret, so a person pastes it themselves: send them this address (Settings → " +
        "Calendar connection, signed in to Arctic). get_settings → myCalendar shows when it is connected.",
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
  const purpose = args.purpose === "booking" || args.purpose === "directory" ? args.purpose : null;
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

const listCalendarEventsTool: Handler = async (ctx, args) => {
  const from = typeof args.from === "string" ? args.from.trim() : "";
  const to = typeof args.to === "string" ? args.to.trim() : "";
  if (!from || !to) {
    return errorResult("from and to are required: ISO 8601 dates, to after from, at most 45 days apart.");
  }
  // Event titles and attendee names were written by whoever sent the invite.
  return fromRoute(await calendarEventsRoute(sessionOf(ctx), routeRequest("GET", "/api/calendar/events", { query: { from, to } })), {
    untrusted: true,
  });
};

const syncCalendarNowTool: Handler = async (ctx) => fromRoute(await syncCalendarNowRoute(sessionOf(ctx)));

const importTeammatePhotosTool: Handler = async (ctx) => fromRoute(await importPhotosRoute(sessionOf(ctx)));

export const calendarToolset: McpToolset = [
  {
    def: {
      name: "connect_calendar",
      title: "Connect my calendar",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Connect YOUR calendar so the notetaker can join its meetings and booking links can see your free time. " +
        "For google or microsoft it returns the address that starts the provider's consent screen, which the " +
        "person opens in their browser while signed in (nothing is connected until they finish); purpose " +
        "'booking' also asks to write events (booking links), 'directory' to read teammates' photos. For ics it " +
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
            enum: ["booking", "directory"],
            description: "Extra access to ask for: booking (write events for booking links) or directory (teammates' photos)",
          },
        },
        required: ["provider"],
      },
    },
    handler: connectCalendarTool,
  },
  {
    def: {
      name: "list_calendar_events",
      title: "List my calendar events",
      annotations: { readOnlyHint: true, openWorldHint: true },
      description:
        "Read YOUR connected calendar's events between two dates, as the Calendar view shows them: title, time, " +
        "meeting link, organizer and attendees (with teammates matched to their accounts). At most 45 days per " +
        "call. A provider outage answers events [] with `error`; `needs_reconnect` means the person must " +
        "reconnect (connect_calendar). Meetings the notetaker recorded are in list_meetings.",
      inputSchema: {
        type: "object",
        properties: {
          from: { type: "string", description: "Start of the window, ISO 8601" },
          to: { type: "string", description: "End of the window, ISO 8601, after from and at most 45 days later" },
        },
        required: ["from", "to"],
      },
    },
    handler: listCalendarEventsTool,
  },
  {
    def: {
      name: "sync_calendar_now",
      title: "Sync my calendar now",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description:
        "The Sync button: read YOUR calendar now instead of waiting for the next sweep, importing new and moved " +
        "meetings, dropping cancelled ones, and sending the notetaker where your auto-join rule says; teammates' " +
        "photos are refreshed too when the directory was granted. Returns how many meetings were created, " +
        "updated, cancelled and dispatched. With no calendar connected it says so (connect_calendar).",
      inputSchema: { type: "object", properties: {} },
    },
    handler: syncCalendarNowTool,
  },
  {
    def: {
      name: "import_teammate_photos",
      title: "Import teammates' photos",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description:
        "Bring teammates' and contacts' photos in from YOUR Google or Microsoft directory, so meeting attendees " +
        "show faces for everyone in the organization. Needs the directory granted: when it is not, the answer " +
        "says so (connect_calendar with purpose 'directory' asks for it). Not available on an iCal connection.",
      inputSchema: { type: "object", properties: {} },
    },
    handler: importTeammatePhotosTool,
  },
];
