import { isOrgEmail } from "./attendees";
import { refreshNeedsReconnect as sharedRefreshNeedsReconnect } from "@codefox/shared/integrations/oauth";
import { detectPlatform, MAX_MEETING_URL_LENGTH } from "./meeting-url";

/**
 * The provider-neutral half of the calendar layer: the event DTOs every
 * consumer already speaks, plus the four helpers that were never Google-shaped
 * to begin with (`emailFromIdToken`, `toUtcIso`, `meetingUrlInText`,
 * `mapAttendees`). `lib/calendar.ts` (Google) and `lib/calendar-microsoft.ts`
 * both build these; nothing below knows which provider it came from.
 *
 * Pure (NO server-only imports) so it is directly unit-testable and importable
 * from client-safe modules like `lib/calendar-merge.ts` — same precedent as
 * `lib/crypto-core.ts`. Nothing here reads a secret; the OAuth bodies stay in
 * the two `server-only` provider modules.
 */

/**
 * Best-effort email from an OIDC id_token (already trusted: came over TLS).
 * Returns the first `claims` entry that holds a non-empty string, so a caller
 * states its own provider's claim order: Google puts the address in `email`,
 * while Entra frequently carries `preferred_username` or `upn` instead
 * depending on how the tenant is configured.
 */
export function emailFromIdToken(idToken: string | undefined, claims: string[]): string | null {
  if (!idToken) return null;
  try {
    const payload = idToken.split(".")[1];
    const json = Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString(
      "utf8"
    );
    const parsed = JSON.parse(json) as Record<string, unknown>;
    for (const claim of claims) {
      const value = parsed[claim];
      if (typeof value === "string" && value) return value;
    }
    return null;
  } catch {
    return null;
  }
}

export type CalendarEventResponseStatus = "needsAction" | "declined" | "tentative" | "accepted";

export interface CalendarEventAttendee {
  email: string;
  displayName?: string;
  responseStatus: CalendarEventResponseStatus;
  /** True when this attendee row IS the connected user. */
  self: boolean;
  /** True when attendee's email domain matches the connected user's org domain. */
  isOrgMember: boolean;
  /**
   * users.id when the attendee's email matches a known user row. Populated at
   * the route boundary (never inside the Google-only helpers below).
   */
  userId?: string;
  /**
   * users.image when the attendee matches a known user. Also route-populated.
   */
  image?: string;
}

interface CalendarEventOrganizer {
  email: string;
  displayName?: string;
  self: boolean;
}

/** A Google Calendar event, any kind, linked or not: what booking reads for busy time. */
export interface CalendarEvent {
  /** Google event id — stable per instance when `singleEvents=true`. */
  id: string;
  /** Cross-account de-dupe key (unused by us, kept for future org merges). */
  iCalUID?: string;
  title: string;
  /** UTC ISO (`...Z`) from `start.dateTime`, or date-only `start.date` (all-day). */
  start: string;
  /** UTC ISO (`...Z`) from `end.dateTime`, or date-only `end.date` (all-day). */
  end: string;
  /** Google's canonical HTML URL for the event (open-in-calendar). */
  htmlLink: string;
  description?: string;
  location?: string;
  organizer: CalendarEventOrganizer;
  attendees: CalendarEventAttendee[];
  /** hangoutLink OR the first `video` conferenceData entry point. */
  meetingUrl?: string;
  isAllDay: boolean;
  /** Google's own status. Cancelled instances are filtered server-side. */
  status: "confirmed" | "tentative";
  /** False for one that leaves its time free (Google's "transparent", Outlook's "free"). */
  busy: boolean;
  /** Marked private by whoever made it. */
  private: boolean;
  /** When it was made, UTC ISO. Absent from a calendar link. */
  createdAt?: string;
  /** When the provider last changed it, UTC ISO: of two copies the later one is true. Absent from a calendar link. */
  changedAt?: string;
}

export interface ListAllUpcomingEventsOptions {
  fromISO: string;
  toISO: string;
  /** Cap page size; helper does not paginate for MVP. */
  maxResults?: number;
}

export interface UpcomingEvent {
  id: string;
  /**
   * The id this same event had under an earlier way of naming it. A row, or a
   * delete, stored under it is still this event's.
   */
  formerId?: string;
  /** For cancelled stubs, whatever Google still reports, or "Meeting". */
  title: string;
  /** For cancelled stubs that carry no conference data, `""`. */
  meetingUrl: string;
  /** UTC ISO (`...Z`) start time. For cancelled stubs missing `start.dateTime`, `""`. */
  start: string;
  /** UTC ISO (`...Z`) end time, from `e.end?.dateTime`. Absent for all-day-skip candidates
   *  and cancelled stubs — the sync engine only needs it for confirmed events
   *  (durationSec = end − start). */
  end?: string;
  /**
   * Google's status for this instance. `"cancelled"` entries only appear when
   * the caller fetches with `showDeleted: true` (see `listUpcomingMeetEvents`)
   * and are emitted as minimal stubs — see that function's doc comment.
   */
  status: "confirmed" | "cancelled";
  /**
   * Event organizer, mapped from `GCalEvent.organizer`. Omitted (not a blank
   * email) when Google doesn't report an organizer email — drives the
   * `organizer_only` auto-join rule (`lib/auto-join.ts`).
   */
  organizer?: { email: string; self: boolean };
  /** True if any attendee is outside the org's domain. */
  hasExternalGuest: boolean;
  /** Full attendee list, mapped from the raw Google event. Optional so
   *  existing callers keep compiling; new consumers (sync/T7) read this. */
  attendees?: CalendarEventAttendee[];
  /**
   * The organizer flagged this event private on their own calendar (Google
   * `visibility` of `private` or `confidential`). Derived to a plain boolean
   * here on purpose: Google's four-value vocabulary stops at this boundary, so
   * downstream (auto-share) only ever reasons about "the organizer said this is
   * private", never about Google's enum. Always defined — a missing or
   * unrecognized flag reads as `false`.
   */
  organizerPrivate: boolean;
}

/**
 * Normalize a Google `dateTime` to canonical UTC ISO (`YYYY-MM-DDTHH:mm:ss.sssZ`)
 * at ingestion. Google returns offset-local ISO (`2026-07-18T11:00:00+02:00`)
 * for calendars outside UTC, and `lib/db.ts`'s SQL windows
 * (`listCalMeetingsForOwner` / `listDueUpcomingCal`) string-compare the TEXT
 * `started_at` column against Z-suffixed bounds — lexically correct only when
 * everything stored is Z-normalized. Normalizing once here keeps a single
 * invariant for every consumer (SQL windows, `sync-plan` string diffs,
 * `calendar-merge`'s `${id}:${start}` pairing key).
 *
 * Dedupe-key note: `Meeting.calendarEventId` embeds this start
 * (`${eventId}:${startISO}`), so rows stored before this normalization carry
 * an offset-format key. The sync planner matches on the BARE event id
 * (`lib/sync-plan.ts` `bareEventId`) and treats the start/key change as a
 * reschedule-style update — same row id, refreshed fields — so no duplicates.
 *
 * All-day `date` values (`2026-07-20`) must NEVER pass through here — they
 * stay date-only by design (callers branch on `dateTime` presence first).
 * Unparsable input falls back to the raw string rather than throwing, so one
 * corrupt event can't abort a whole connection's sync.
 */
export function toUtcIso(dateTime: string): string {
  const ms = Date.parse(dateTime);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : dateTime;
}

/**
 * Google does not put Microsoft-organized joins into `conferenceData`; forwarded
 * invites normally carry the Teams link in location or description instead.
 * Extract URL-shaped runs, decode the small set of HTML entities Calendar keeps
 * in rich descriptions, then validate the actual host via the shared platform
 * detector. This avoids accepting a mere `teams.microsoft.com` mention inside
 * an unrelated URL's path.
 */
export function meetingUrlInText(text: string | undefined): string | null {
  if (!text) return null;
  const candidates = text.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  for (const raw of candidates) {
    // Longer is not a meeting link, and the trailing pattern below is quadratic on a long run of punctuation.
    if (raw.length > MAX_MEETING_URL_LENGTH) continue;
    const decoded = raw
      .replace(/&(?:amp|#38);/gi, "&")
      .replace(/[),.;!?]+$/, "");
    try {
      const url = new URL(decoded);
      if (detectPlatform(url.toString()) !== "unknown") {
        return url.toString();
      }
    } catch {
      // One malformed URL in an invite must not hide a later valid Teams URL.
    }
  }
  return null;
}

/**
 * The subset of a provider's raw attendee row that `mapAttendees` reads.
 * Google's `GCalEvent["attendees"]` satisfies it as-is; Graph's attendee rows
 * are reshaped onto it by the Microsoft module.
 */
export interface RawAttendee {
  email?: string;
  displayName?: string;
  responseStatus?: string;
  /** Google flags the connected user's own row. Graph does not — see `selfEmail`. */
  self?: boolean;
}

/**
 * `selfEmail` is the escape hatch for providers that don't flag the connected
 * user's own attendee row: when the raw row carries no `self`, self is decided
 * by case-insensitive email equality against it. Google passes nothing and
 * keeps its own flag.
 */
export function mapAttendees(
  raw: RawAttendee[] | undefined,
  ownDomain: string,
  selfEmail?: string
): CalendarEventAttendee[] {
  const self = selfEmail?.toLowerCase();
  const out: CalendarEventAttendee[] = [];
  for (const a of raw ?? []) {
    if (!a.email) continue;
    const responseStatus = (a.responseStatus ?? "needsAction") as CalendarEventResponseStatus;
    out.push({
      email: a.email,
      displayName: a.displayName,
      responseStatus,
      self: a.self ?? (!!self && a.email.toLowerCase() === self),
      isOrgMember: isOrgEmail(a.email, ownDomain),
    });
  }
  return out;
}

export interface ListUpcomingMeetEventsOptions {
  /** Days ahead of now to fetch. Default 7 — the sync engine's import-ahead
   *  window (§3.1 of the auto-join architecture notes). `0` ends the window at
   *  now, for a history-only fetch. */
  lookaheadDays?: number;
  /**
   * Days BEHIND now to fetch, so already-finished calls can be imported as
   * history rows. Default 0 — the schedule fetch keeps its 60s lookbehind,
   * which exists only to catch a call that started moments ago, not to import
   * the past.
   */
  lookbehindDays?: number;
  /** Gives the read up (one calendar that does not answer must not hold up the others). */
  signal?: AbortSignal;
}

export interface ListUpcomingMeetEventsResult {
  events: UpcomingEvent[];
  /** Every event of the window, call or not, as the person's own calendar shows it (lib/calendar-events.ts). */
  all?: CalendarEvent[];
  /**
   * True when the window still had events left after `MAX_PAGES` — i.e. Google
   * handed back a `nextPageToken` we chose not to follow. Callers use it to
   * suppress disappearance-based cancellation for the tick (a short read can't
   * prove an event is really gone) — see `lib/sync-plan.ts`.
   */
  truncated: boolean;
}

/**
 * Did the provider refuse the refresh token for good, so only a fresh consent can bring the connection back?
 * The rules (`invalid_grant`, Entra's `interaction_required` and AADSTS codes, and never a 5xx or a 429) live in
 * `@codefox/shared/integrations/oauth`; this is the name the rest of Arctic imports.
 */
export const refreshNeedsReconnect = sharedRefreshNeedsReconnect;

/**
 * Thrown by `getValidAccessToken` for a connection whose refresh token the
 * provider has refused (see `refreshNeedsReconnect`). The message carries no
 * provider body, so it is safe to log.
 */
export class CalendarNeedsReconnectError extends Error {
  constructor() {
    super("calendar connection needs to be reconnected");
    this.name = "CalendarNeedsReconnectError";
  }
}
