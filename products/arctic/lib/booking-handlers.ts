import { NextResponse } from "next/server";
import type { SessionCtx } from "./auth";
import {
  bookingUrl,
  cancelBooking,
  createBookingType,
  defaultBookingTypeInput,
  deleteBookingType,
  getBookingType,
  getOwnBooking,
  listBookingTypes,
  listUpcomingBookings,
  parseBookingTypeInput,
  slugify,
  syncBookings,
  updateBookingType,
} from "./booking";
import { BOOKING_NOT_OFFERED, bookingBlocker, bookingLinksOffered } from "./calendar-booking";
import { configuredProviders } from "./calendar-provider";
import { crmDestination } from "./crm-notify";
import { dbConfigured, getCalendarConnection } from "./db";
import { PLAYGROUND_PUBLIC_LINK_REFUSAL, PUBLIC_LINKS_OFF_REFUSAL, playgroundOn, publicLinksOff } from "./playground";

/**
 * The booking routes' rules that are more than a lookup, moved out of the
 * route files so the web app's Booking view and the MCP tools
 * (lib/mcp-booking.ts) run the same code. Each takes the caller's session and
 * answers with the route's own response.
 */

/** One person's links are a short list they manage by hand; this stops a script filling the table. */
const MAX_TYPES = 20;

/**
 * The caller's booking links, the meetings booked through them that are still
 * to come, and whether their calendar can take bookings (`blocker` null) or
 * what stands in the way. Personal: a member sees only their own. `offered`
 * says whether this server can take bookings at all (`bookingLinksOffered`).
 *
 * `crmPaired` says whether "create a lead" can do anything on this install, so
 * the switch is drawn only where it works.
 */
export async function bookingOverviewRoute(ctx: SessionCtx): Promise<Response> {
  if (!dbConfigured() || playgroundOn()) {
    return NextResponse.json({ available: false, reason: playgroundOn() ? "playground" : "no_database" });
  }
  const conn = await getCalendarConnection(ctx.userId);
  // The calendar wins: a meeting deleted or moved there is not listed here as it was.
  await syncBookings(ctx.userId);
  const [types, bookings] = await Promise.all([listBookingTypes(ctx.userId), listUpcomingBookings(ctx.userId)]);
  return NextResponse.json({
    available: true,
    blocker: bookingBlocker(conn),
    // Whether a link can be made here at all; the page draws "New link" from this alone.
    offered: bookingLinksOffered(),
    provider: conn?.provider ?? null,
    providers: configuredProviders(),
    crmPaired: crmDestination() !== null,
    types: types.map((t) => ({ ...t, url: bookingUrl(t.slug) })),
    bookings: bookings.map((b) => ({
      id: b.id,
      typeId: b.typeId,
      title: b.title,
      startsAt: b.startsAt,
      endsAt: b.endsAt,
      guestName: b.guestName,
      guestEmail: b.guestEmail,
      guestNote: b.guestNote,
      meetingUrl: b.meetingUrl,
    })),
  });
}

/**
 * Create a booking link for the caller. The body names what differs from the
 * defaults (30 minutes, weekdays nine to five in `timeZone`); `title` is
 * required. With no `slug` the address is made from the title, and a taken one
 * gets a number on the end rather than a refusal.
 *
 * Refused where the server cannot take bookings (`bookingLinksOffered`): a link
 * made there could never be booked.
 */
export async function createBookingTypeRoute(ctx: SessionCtx, req: Request): Promise<Response> {
  if (playgroundOn()) return NextResponse.json({ error: PLAYGROUND_PUBLIC_LINK_REFUSAL }, { status: 403 });
  if (publicLinksOff()) return NextResponse.json({ error: PUBLIC_LINKS_OFF_REFUSAL }, { status: 403 });
  if (!dbConfigured()) return NextResponse.json({ error: "Booking links need the install's database" }, { status: 409 });
  if (!bookingLinksOffered()) {
    return NextResponse.json({ error: BOOKING_NOT_OFFERED }, { status: 409 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const input = parseBookingTypeInput(raw, defaultBookingTypeInput(typeof raw.timeZone === "string" ? raw.timeZone : "UTC"));
  if ("error" in input) return NextResponse.json({ error: input.error }, { status: 400 });
  if (!input.title) return NextResponse.json({ error: "Give the meeting a name" }, { status: 400 });
  if ((await listBookingTypes(ctx.userId)).length >= MAX_TYPES) {
    return NextResponse.json({ error: `You can have up to ${MAX_TYPES} booking links` }, { status: 409 });
  }

  const chosen = input.slug !== "";
  // "hana-intro-call": the person's name first, so two people's "Intro call" are two addresses that say
  // whose they are, and one address found does not point at the next.
  const who = slugify(ctx.email.split("@")[0]!.split(/[._+]/)[0] ?? "");
  const fromTitle = [who, slugify(input.title)].filter(Boolean).join("-").slice(0, 60).replace(/-+$/, "");
  // An address is at least three characters; one that makes less gets a word to stand on.
  const base = chosen ? input.slug : fromTitle.length >= 3 ? fromTitle : `${fromTitle || "book"}-meeting`;
  // "intro-call", then "intro-call-2"...: an address somebody else has is not the person's problem to solve.
  for (let n = 1; n <= 30; n++) {
    const slug = n === 1 ? base : `${base.slice(0, 56).replace(/-+$/, "")}-${n}`;
    const made = await createBookingType(ctx, { ...input, slug });
    if (made !== "slug_taken") return NextResponse.json({ ...made, url: bookingUrl(made.slug) }, { status: 201 });
    if (chosen) break;
  }
  return NextResponse.json({ error: "That address is taken. Choose another." }, { status: 409 });
}

/** Change one of the caller's booking links. The body names only what changes. */
export async function updateBookingTypeRoute(ctx: SessionCtx, req: Request, id: string): Promise<Response> {
  const existing = await getBookingType(id, ctx.userId);
  if (!existing) return NextResponse.json({ error: "No such booking link" }, { status: 404 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const input = parseBookingTypeInput(body, existing);
  if ("error" in input) return NextResponse.json({ error: input.error }, { status: 400 });
  // Switching a dormant page on publishes it; pages already live keep serving and can still be edited or paused.
  if (publicLinksOff() && input.active && !existing.active) {
    return NextResponse.json({ error: PUBLIC_LINKS_OFF_REFUSAL }, { status: 403 });
  }
  const saved = await updateBookingType(id, ctx.userId, input);
  if (saved === "slug_taken") return NextResponse.json({ error: "That address is taken. Choose another." }, { status: 409 });
  if (!saved) return NextResponse.json({ error: "No such booking link" }, { status: 404 });
  return NextResponse.json({ ...saved, url: bookingUrl(saved.slug) });
}

/** Remove one of the caller's booking links. Meetings already booked through it stay booked. */
export async function deleteBookingTypeRoute(ctx: SessionCtx, id: string): Promise<Response> {
  if (!(await deleteBookingType(id, ctx.userId))) {
    return NextResponse.json({ error: "No such booking link" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}

/** The host cancels a meeting somebody booked with them; the calendar tells the guest. */
export async function cancelBookingRoute(ctx: SessionCtx, id: string): Promise<Response> {
  const booking = await getOwnBooking(id, ctx.userId);
  if (!booking || booking.status === "held") return NextResponse.json({ error: "No such booking" }, { status: 404 });
  const outcome = await cancelBooking(booking, "host");
  if (outcome === "failed") {
    return NextResponse.json({ error: "The meeting could not be removed from your calendar. Try again in a moment." }, { status: 502 });
  }
  return NextResponse.json({ ok: true, calendarUpdated: outcome !== "cancelled_unsynced" });
}
