import "server-only";
import {
  bookingOverviewRoute,
  cancelBookingRoute,
  createBookingTypeRoute,
  deleteBookingTypeRoute,
  updateBookingTypeRoute,
} from "./booking-handlers";
import { BOOKING_LIMITS } from "./booking-slots";
import type { McpToolset } from "./mcp-server";
import { errorResult, fromRoute, routeRequest, sessionOf, type Handler } from "./mcp-kit";

/**
 * Booking links over MCP: the Booking view's links (the page a guest books a
 * meeting on), the meetings booked through them, and the host's cancel. Every
 * tool runs the route's own rules (lib/booking-handlers.ts) as the caller, so a
 * link is the caller's own exactly as on the screen: nobody reads or changes
 * another person's links. The guest's own pages (`/b/<slug>`, its slots, the
 * booking and the guest's cancel link) are the guest's, not the workspace's.
 */

/** The link's settings, tool parameter to the route's body key. */
const LINK_FIELDS: Record<string, string> = {
  title: "title",
  description: "description",
  slug: "slug",
  duration_min: "durationMin",
  buffer_min: "bufferMin",
  notice_min: "noticeMin",
  horizon_days: "horizonDays",
  time_zone: "timeZone",
  hours: "hours",
  crm_lead: "crmLead",
  active: "active",
};

function linkBody(args: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const [param, key] of Object.entries(LINK_FIELDS)) if (args[param] !== undefined) body[key] = args[param];
  return body;
}

const idArg = (args: Record<string, unknown>, name: string) =>
  typeof args[name] === "string" ? (args[name] as string).trim() : "";

const listBookingLinksTool: Handler = async (ctx) =>
  // Guests type their name and a note on the public page: someone else's words.
  fromRoute(await bookingOverviewRoute(sessionOf(ctx)), { untrusted: true });

const createBookingLinkTool: Handler = async (ctx, args) => {
  if (typeof args.title !== "string" || !args.title.trim()) {
    return errorResult("title is required: the meeting's name as a guest sees it (up to 120 characters).");
  }
  return fromRoute(await createBookingTypeRoute(sessionOf(ctx), routeRequest("POST", "/api/booking/types", { body: linkBody(args) })));
};

const updateBookingLinkTool: Handler = async (ctx, args) => {
  const id = idArg(args, "booking_link_id");
  if (!id) return errorResult("booking_link_id is required: a link's id from list_booking_links → types.");
  const body = linkBody(args);
  if (Object.keys(body).length === 0) {
    return errorResult(`Nothing to change: send any of ${Object.keys(LINK_FIELDS).join(", ")}.`);
  }
  return fromRoute(await updateBookingTypeRoute(sessionOf(ctx), routeRequest("PUT", `/api/booking/types/${encodeURIComponent(id)}`, { body }), id));
};

const deleteBookingLinkTool: Handler = async (ctx, args) => {
  const id = idArg(args, "booking_link_id");
  if (!id) return errorResult("booking_link_id is required: a link's id from list_booking_links → types.");
  return fromRoute(await deleteBookingTypeRoute(sessionOf(ctx), id));
};

const cancelBookingTool: Handler = async (ctx, args) => {
  const id = idArg(args, "booking_id");
  if (!id) return errorResult("booking_id is required: a booking's id from list_booking_links → bookings.");
  return fromRoute(await cancelBookingRoute(sessionOf(ctx), id));
};

const LINK_PROPERTIES = {
  title: { type: "string", description: "The meeting's name as a guest sees it, up to 120 characters" },
  description: { type: "string", description: "A short description on the booking page, under 1,000 characters" },
  slug: {
    type: "string",
    description: "The link's address after /b/: 3 to 60 lower-case letters, numbers and hyphens (default: made from your name and the title)",
  },
  duration_min: {
    type: "integer",
    minimum: BOOKING_LIMITS.durationMin.min,
    maximum: BOOKING_LIMITS.durationMin.max,
    description: "How long a booked meeting lasts, in minutes (default 30)",
  },
  buffer_min: {
    type: "integer",
    minimum: BOOKING_LIMITS.bufferMin.min,
    maximum: BOOKING_LIMITS.bufferMin.max,
    description: "Minutes kept free around your other meetings",
  },
  notice_min: {
    type: "integer",
    minimum: BOOKING_LIMITS.noticeMin.min,
    maximum: BOOKING_LIMITS.noticeMin.max,
    description: "The least notice a guest must give, in minutes (up to 30 days)",
  },
  horizon_days: {
    type: "integer",
    minimum: BOOKING_LIMITS.horizonDays.min,
    maximum: BOOKING_LIMITS.horizonDays.max,
    description: "How many days ahead a guest can book",
  },
  time_zone: { type: "string", description: "The IANA time zone your hours are in, e.g. Europe/London (default UTC)" },
  hours: {
    type: "object",
    description:
      'Bookable hours per weekday: keys mon to sun, each a list of ["HH:MM","HH:MM"] stretches in order, ' +
      `at most ${BOOKING_LIMITS.stretchesPerDay} a day; [] for a day off. Default weekdays 09:00 to 17:00.`,
  },
  crm_lead: { type: "boolean", description: "Create a lead in the CRM for each booking (list_booking_links → crmPaired says whether it can)" },
  active: { type: "boolean", description: "Whether the link takes bookings; false pauses it without deleting it" },
} as const;

export const bookingToolset: McpToolset = [
  {
    def: {
      name: "list_booking_links",
      title: "List my booking links and bookings",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read the Booking view: your booking links (each with its public url, hours, length and whether it is " +
        "active), the meetings guests booked through them that are still to come (guest name, email and note), " +
        "and whether your calendar can take bookings (`blocker` null) or what stands in the way. Your own links " +
        "only. Use it before update_booking_link, delete_booking_link or cancel_booking for the ids.",
      inputSchema: { type: "object", properties: {} },
    },
    handler: listBookingLinksTool,
  },
  {
    def: {
      name: "create_booking_link",
      title: "Create a booking link",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Create a booking link: a public page where anyone with the address can book a meeting with you in your " +
        "free time, which then lands on your calendar. Only title is required; everything else starts at the " +
        "defaults (30 minutes, weekdays 09:00 to 17:00). Refused where your calendar cannot take bookings " +
        "(list_booking_links → blocker). Returns the link with its url.",
      inputSchema: { type: "object", properties: { ...LINK_PROPERTIES }, required: ["title"] },
    },
    handler: createBookingLinkTool,
  },
  {
    def: {
      name: "update_booking_link",
      title: "Change a booking link",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Change one of your booking links: its name, address, length, hours, notice, how far ahead people can " +
        "book, or pause it with active=false. Only the fields you send change. Changing the slug changes the " +
        "public address, and the old one stops working.",
      inputSchema: {
        type: "object",
        properties: {
          booking_link_id: { type: "string", description: "The link's id from list_booking_links → types" },
          ...LINK_PROPERTIES,
        },
        required: ["booking_link_id"],
      },
    },
    handler: updateBookingLinkTool,
  },
  {
    def: {
      name: "delete_booking_link",
      title: "Delete a booking link",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      confirm: { arg: "booking_link_id" },
      description:
        "Delete one of your booking links: its public page stops taking bookings for good. Meetings already " +
        "booked through it stay booked (cancel_booking cancels one). To stop it for a while, use " +
        "update_booking_link with active=false instead.",
      inputSchema: {
        type: "object",
        properties: { booking_link_id: { type: "string", description: "The link's id from list_booking_links → types" } },
        required: ["booking_link_id"],
      },
    },
    handler: deleteBookingLinkTool,
  },
  {
    def: {
      name: "cancel_booking",
      title: "Cancel a booked meeting",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      confirm: { arg: "booking_id" },
      description:
        "Cancel a meeting a guest booked with you through one of your links: it is removed from your calendar, " +
        "and the calendar tells the guest. Your own bookings only. Cannot be undone; the guest would have to " +
        "book again.",
      inputSchema: {
        type: "object",
        properties: { booking_id: { type: "string", description: "The booking's id from list_booking_links → bookings" } },
        required: ["booking_id"],
      },
    },
    handler: cancelBookingTool,
  },
];
