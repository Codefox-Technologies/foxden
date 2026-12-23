import "server-only";
import { createHash } from "node:crypto";
import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { googleDeleteEvent, googleGetEvent, googleInsertEvent, googlePatchEvent } from "@codefox/shared/integrations/google-api";
import { graphCancelEvent, graphCreateEvent, graphGetEvent, graphUpdateEvent } from "@codefox/shared/integrations/graph-api";
import { grantedFeatures } from "@codefox/shared/integrations/scopes";
import { configuredProviders, isOrgCalendar } from "./calendar-provider";
import { graphUtcIso } from "./calendar-microsoft";
import { toUtcIso } from "./calendar-shared";
import type { CalendarConnection } from "./db";

/**
 * The only code that writes to somebody's calendar; everything else is read-only. It needs the
 * `calendarBooking` scope, granted in a consent of its own. A calendar connected by an iCal address, and the
 * org calendar's app-only grant, cannot book.
 */

/** False on a server with neither Google nor Microsoft set up. The Booking page and the API both ask this. */
export function bookingLinksOffered(): boolean {
  return Object.values(configuredProviders()).some(Boolean);
}

export const BOOKING_NOT_OFFERED =
  "Booking links need a Google or Microsoft calendar, and this server has neither connected.";

/**
 * Whatever else is true of the connection: a lapsed one must be asked for this scope again, or reconnecting
 * would quietly switch the person's links off.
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

export function calendarAccount(conn: Pick<CalendarConnection, "provider" | "googleEmail">): string {
  return `${conn.provider ?? "google"}:${conn.googleEmail.trim().toLowerCase()}`;
}

/** Null when it can. */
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

/**
 * Chosen by us (Google takes any base32hex id), so the insert is idempotent and a write whose answer never
 * arrived can be found and taken back.
 */
function googleEventId(bookingId: string): string {
  return createHash("sha256").update(bookingId).digest("hex").slice(0, 40);
}

/** Google draws a description as HTML. */
function asText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export interface BookedEventInput {
  /** Makes the write idempotent on both providers. */
  bookingId: string;
  title: string;
  description: string;
  startISO: string;
  endISO: string;
  guests: { name?: string; email: string }[];
  location?: string;
  /** Default true. */
  video?: boolean;
}

export interface BookedEvent {
  eventId: string;
  meetingUrl: string | null;
}

/** The provider sends the guest the invitation; Arctic sends no mail. */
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
        attendees: input.guests.map((g) => ({ email: g.email, displayName: g.name })),
        ...(input.location ? { location: input.location } : {}),
        ...(input.video === false
          ? {}
          : { conferenceData: { createRequest: { requestId: input.bookingId, conferenceSolutionKey: { type: "hangoutsMeet" } } } }),
        reminders: { useDefault: true },
        guestsCanModify: false,
      },
      { conferenceDataVersion: 1, sendUpdates: "all" },
    ).catch(async (err) => {
      // An answer that never arrived can still be an event that was made: take it back, because the guest is about
      // to be told it failed. A refusal with an answer made nothing.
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
    attendees: input.guests.map((g) => ({ emailAddress: { address: g.email, name: g.name ?? g.email }, type: "required" })),
    ...(input.location ? { location: { displayName: input.location } } : {}),
  };
  if (input.video === false) return { eventId: (await graphCreateEvent(accessToken, body)).id, meetingUrl: null };
  try {
    const event = await graphCreateEvent(accessToken, {
      ...body,
      isOnlineMeeting: true,
      onlineMeetingProvider: "teamsForBusiness",
    });
    return { eventId: event.id, meetingUrl: event.onlineMeeting?.joinUrl ?? null };
  } catch (err) {
    // A mailbox with no Teams refuses the online meeting, not the event. Nothing was created, so asking again
    // without it books once.
    if (!(err instanceof ProviderApiError) || err.kind !== "invalid") throw err;
    const event = await graphCreateEvent(accessToken, body);
    return { eventId: event.id, meetingUrl: null };
  }
}

/** The provider tells the guest. An event already gone counts as done. */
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

export interface OwnedEvent {
  title: string;
  startISO: string;
  endISO: string;
  isAllDay: boolean;
  /** The person made it; anybody else's copy is not theirs to move or cancel. */
  theirs: boolean;
}

/** Read from the calendar itself, never from what the sync kept; null when gone or cancelled. */
export async function readOwnedEvent(conn: CalendarConnection, accessToken: string, eventId: string): Promise<OwnedEvent | null> {
  try {
    if ((conn.provider ?? "google") === "google") {
      const e = await googleGetEvent(accessToken, "primary", eventId);
      if (e.status === "cancelled") return null;
      const start = e.start?.dateTime ?? e.start?.date ?? "";
      const end = e.end?.dateTime ?? e.end?.date ?? "";
      const organizer = e.organizer as { self?: boolean } | undefined;
      // Google names no organizer on an event with nobody else on it.
      return { title: e.summary ?? "", startISO: toUtcIso(start), endISO: toUtcIso(end), isAllDay: !e.start?.dateTime, theirs: !organizer || organizer.self === true };
    }
    const e = await graphGetEvent(accessToken, eventId);
    if (e.isCancelled || !e.start || !e.end) return null;
    return { title: e.subject ?? "", startISO: graphUtcIso(e.start), endISO: graphUtcIso(e.end), isAllDay: e.isAllDay === true, theirs: e.isOrganizer === true };
  } catch (err) {
    if (err instanceof ProviderApiError && (err.kind === "not_found" || err.kind === "invalid")) return null;
    throw err;
  }
}

/** The provider tells its guests. Of a series, only this one. */
export async function changeOwnedEvent(
  conn: CalendarConnection,
  accessToken: string,
  eventId: string,
  change: { title?: string; startISO?: string; endISO?: string; location?: string },
): Promise<void> {
  const time = (iso: string) => (conn.provider === "microsoft" ? { dateTime: iso.replace(/Z$/, ""), timeZone: "UTC" } : { dateTime: iso });
  const when = change.startISO && change.endISO ? { start: time(change.startISO), end: time(change.endISO) } : {};
  if (conn.provider === "microsoft") {
    await graphUpdateEvent(accessToken, eventId, {
      ...when,
      ...(change.title !== undefined ? { subject: change.title } : {}),
      ...(change.location !== undefined ? { location: { displayName: change.location } } : {}),
    });
    return;
  }
  const body = { ...when, ...(change.title !== undefined ? { summary: change.title } : {}), ...(change.location !== undefined ? { location: change.location } : {}) };
  await googlePatchEvent(accessToken, "primary", eventId, body, { sendUpdates: "all" });
}
