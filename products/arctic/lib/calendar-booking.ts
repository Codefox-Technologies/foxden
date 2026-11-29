import "server-only";
import { createHash } from "node:crypto";
import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { googleDeleteEvent, googleInsertEvent } from "@codefox/shared/integrations/google-api";
import { graphCancelEvent, graphCreateEvent } from "@codefox/shared/integrations/graph-api";
import { grantedFeatures } from "@codefox/shared/integrations/scopes";
import { configuredProviders, isOrgCalendar } from "./calendar-provider";
import type { CalendarConnection } from "./db";

/**
 * The only place Arctic writes to somebody's calendar: adding the meeting a
 * guest booked through a booking link, and taking it away when it is cancelled
 * (lib/booking.ts). Everything else about a calendar connection is read-only.
 *
 * Writing needs the `calendarBooking` scope, which a person grants in a
 * consent of its own when they turn booking links on. A calendar connected by
 * its iCal address has nothing to write to, and the org calendar's app-only
 * grant is read-only, so neither can book.
 */

/**
 * Whether this server can take a booking at all: it has a Google or Microsoft
 * connection set up, so someone can connect a calendar Arctic may write to. A
 * server with neither (a standalone install, where iCal is the only calendar)
 * never can. The one check every surface reads: the Booking page draws no "New
 * link" without it, and the API refuses to make one.
 */
export function bookingLinksOffered(): boolean {
  return Object.values(configuredProviders()).some(Boolean);
}

/** Why a server cannot take bookings, in the words every surface shows. */
export const BOOKING_NOT_OFFERED =
  "Booking links need a Google or Microsoft calendar, and this server has neither connected.";

/**
 * Whether the person granted the write scope, whatever else is true of the
 * connection. This is what a reconnect asks about: a connection that has
 * lapsed must be asked for the scope again, or reconnecting it would quietly
 * switch the person's links off.
 */
export function hasBookingScope(conn: Pick<CalendarConnection, "provider" | "grantedScopes"> | null): boolean {
  if (!conn) return false;
  const provider = conn.provider ?? "google";
  if (provider === "ics" || isOrgCalendar(conn)) return false;
  const granted = conn.grantedScopes ?? [];
  const features: string[] =
    provider === "google" ? grantedFeatures("google", granted) : grantedFeatures("microsoft", granted);
  return features.includes("calendarBooking");
}

/** The calendar a connection writes into, as a booking records it. */
export function calendarAccount(conn: Pick<CalendarConnection, "provider" | "googleEmail">): string {
  return `${conn.provider ?? "google"}:${conn.googleEmail.trim().toLowerCase()}`;
}

/** Why this connection cannot take bookings, or null when it can. */
export function bookingBlocker(
  conn: Pick<CalendarConnection, "provider" | "grantedScopes" | "needsReconnectAt"> | null,
): "no_calendar" | "ics" | "org_calendar" | "needs_reconnect" | "needs_consent" | null {
  if (!conn) return "no_calendar";
  const provider = conn.provider ?? "google";
  if (provider === "ics") return "ics";
  if (isOrgCalendar(conn)) return "org_calendar";
  if (conn.needsReconnectAt) return "needs_reconnect";
  return hasBookingScope(conn) ? null : "needs_consent";
}

export function canBook(conn: Pick<CalendarConnection, "provider" | "grantedScopes" | "needsReconnectAt"> | null): boolean {
  return bookingBlocker(conn) === null;
}

/**
 * The Google event id a booking is written under. Chosen by us (Google takes
 * any id in base32hex, which hex is), so the insert is idempotent and a write
 * whose answer never arrived can still be found and taken back.
 */
export function googleEventId(bookingId: string): string {
  return createHash("sha256").update(bookingId).digest("hex").slice(0, 40);
}

/** Google draws a description as HTML; a guest's words are text. */
function asText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export interface BookedEventInput {
  /** The booking's id: what makes the write idempotent on both providers. */
  bookingId: string;
  title: string;
  description: string;
  startISO: string;
  endISO: string;
  guest: { name: string; email: string };
}

export interface BookedEvent {
  eventId: string;
  meetingUrl: string | null;
}

/**
 * Put the booked meeting in the host's calendar with the guest invited and a
 * fresh video link (Meet on Google, Teams on Microsoft). The provider sends the
 * guest the invitation, so Arctic sends no mail of its own.
 */
export async function createBookedEvent(
  conn: CalendarConnection,
  accessToken: string,
  input: BookedEventInput,
): Promise<BookedEvent> {
  if ((conn.provider ?? "google") === "google") {
    const id = googleEventId(input.bookingId);
    const event = await googleInsertEvent(
      accessToken,
      "primary",
      {
        id,
        summary: input.title,
        description: asText(input.description),
        start: { dateTime: input.startISO },
        end: { dateTime: input.endISO },
        attendees: [{ email: input.guest.email, displayName: input.guest.name }],
        conferenceData: {
          createRequest: { requestId: input.bookingId, conferenceSolutionKey: { type: "hangoutsMeet" } },
        },
        reminders: { useDefault: true },
        guestsCanModify: false,
      },
      { conferenceDataVersion: 1, sendUpdates: "all" },
    ).catch(async (err) => {
      // An answer that never arrived (a timeout, a dropped connection) may be an event that was
      // made and an invitation that was sent. The caller is about to tell the guest it failed, so
      // take the event back; a refusal with an answer made nothing and needs no clean-up.
      if (!(err instanceof ProviderApiError) || err.status === 0 || err.kind === "transient") {
        await googleDeleteEvent(accessToken, "primary", id, { sendUpdates: "all" }).catch(() => {});
      }
      throw err;
    });
    const video = event.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri;
    return { eventId: event.id, meetingUrl: event.hangoutLink ?? video ?? null };
  }

  const body = {
    // Graph answers a repeat of the same transaction with the event it already made.
    transactionId: input.bookingId,
    subject: input.title,
    body: { contentType: "text", content: input.description },
    start: { dateTime: input.startISO.replace(/Z$/, ""), timeZone: "UTC" },
    end: { dateTime: input.endISO.replace(/Z$/, ""), timeZone: "UTC" },
    attendees: [{ emailAddress: { address: input.guest.email, name: input.guest.name }, type: "required" }],
  };
  try {
    const event = await graphCreateEvent(accessToken, {
      ...body,
      isOnlineMeeting: true,
      onlineMeetingProvider: "teamsForBusiness",
    });
    return { eventId: event.id, meetingUrl: event.onlineMeeting?.joinUrl ?? null };
  } catch (err) {
    // A mailbox with no Teams (a personal Outlook account) refuses the online
    // meeting, not the event. Nothing was created, so asking again without it
    // books once, and the meeting simply has no link.
    if (!(err instanceof ProviderApiError) || err.kind !== "invalid") throw err;
    const event = await graphCreateEvent(accessToken, body);
    return { eventId: event.id, meetingUrl: null };
  }
}

/**
 * Take a booked meeting out of the host's calendar and tell the guest. An
 * event that is already gone counts as done: the host deleted it themselves.
 */
export async function cancelBookedEvent(
  conn: CalendarConnection,
  accessToken: string,
  eventId: string,
  message: string,
): Promise<void> {
  try {
    if ((conn.provider ?? "google") === "google") {
      await googleDeleteEvent(accessToken, "primary", eventId, { sendUpdates: "all" });
    } else {
      await graphCancelEvent(accessToken, eventId, message);
    }
  } catch (err) {
    if (err instanceof ProviderApiError && err.kind === "not_found") return;
    throw err;
  }
}
