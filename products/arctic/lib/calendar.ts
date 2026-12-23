import { relayAuthorizeUrl, relayRedirectUri } from "@codefox/shared/integrations/relay.ts";
import "server-only";
import { randomBytes } from "node:crypto";
import {
  GOOGLE_AUTHORIZE_ENDPOINT,
  authorizeUrl,
  exchangeCode as exchangeAuthorizationCode,
  hmacSigner,
  refreshAccessToken as refreshAuthorizationToken,
  signOAuthState,
  verifyOAuthState,
} from "@codefox/shared/integrations/oauth";
import { googleConnectConfig, googleOAuthClient } from "@codefox/shared/integrations/config";
import { googleGetEvent, googleListEventsAll, googleListEventsPage } from "@codefox/shared/integrations/google-api";
import { googleScopesFor, type GoogleFeature } from "@codefox/shared/integrations/scopes";
import { canonicalSuiteFacts } from "@codefox/shared/env/suite";
import {
  emailFromIdToken,
  mapAttendees,
  meetingUrlInText,
  toUtcIso,
  type CalendarEvent,
  type ListAllUpcomingEventsOptions,
  type ListUpcomingMeetEventsOptions,
  type ListUpcomingMeetEventsResult,
  type UpcomingEvent,
} from "./calendar-shared";
import { publicAppUrl } from "./deployment";
import { CALENDAR_PROVIDERS, type OAuthCalendarProvider as CalendarProvider } from "./types";

/**
 * Google Calendar plumbing for bot auto-join: the OAuth consent/exchange/refresh
 * dance and reading a user's upcoming events. Reuses the app's existing Google
 * OAuth client (AUTH_GOOGLE_ID/SECRET) — the admin just adds the Calendar scope
 * and the `/api/calendar/callback` redirect URI to that client.
 *
 * The provider-neutral half — the event DTOs and the mapping helpers both
 * providers share — lives in `./calendar-shared`. It is re-exported below so
 * every existing call site keeps importing its types from `@/lib/calendar`.
 *
 * This module calls into no other provider, and must not: choosing between
 * Google and Microsoft happens one level up, in `./calendar-provider`, which
 * is the only module that imports both. That is also where
 * `getValidAccessToken` now lives — the freshness check and the persist are
 * neutral, only the refresh call differs. The one place the *name* of another
 * provider appears here is the signed OAuth state below, which is neutral
 * plumbing shared by both consent flows and stayed put so the secret
 * precedence it depends on is described exactly once.
 */
export type {
  CalendarEvent,
  CalendarEventAttendee,
  ListAllUpcomingEventsOptions,
  ListUpcomingMeetEventsOptions,
  ListUpcomingMeetEventsResult,
  UpcomingEvent,
} from "./calendar-shared";

/**
 * Pages of 250 events `listUpcomingMeetEvents` will walk before giving up and
 * reporting `truncated`. Four covers ~1000 events in a window — a quarter of
 * history for a heavily-booked calendar — without letting one pathological
 * account hold a sync tick open indefinitely.
 */
const MAX_PAGES = 8;

/**
 * Read-only access to the user's calendar events, plus their identity. Meet's
 * own transcripts are never asked for: Arctic transcribes through its
 * notetaker, and the REST reader that once used the `meet` scope was removed
 * (#1335), so asking would put a promise on the consent screen nothing keeps.
 *
 * Widening this invalidates nothing already stored, but an existing connection
 * carries the scopes it consented to: a user who connected before this has to
 * reconnect before a newly asked scope works for them.
 */
function googleScopes(opts: { booking?: boolean } = {}): string[] {
  const features: GoogleFeature[] = ["calendar"];
  // The one write scope, asked only of a person turning booking links on (lib/booking.ts).
  if (opts.booking) features.push("calendarBooking");
  return googleScopesFor(features);
}

/**
 * Arctic's Google client under the suite's name: `GOOGLE_CLIENT_ID/SECRET` when a box has them, else the
 * `AUTH_GOOGLE_ID/SECRET` Auth.js has always read here (`SUITE_FACT_SPELLINGS`).
 */
function googleConfig() {
  return googleConnectConfig(canonicalSuiteFacts("recall", process.env), calendarRedirectUri());
}

export const googleClientId = (): string | null => googleConfig()?.clientId ?? null;

export function calendarOAuthConfigured(): boolean {
  return googleConfig() !== null;
}

/** Public app base URL used to build the OAuth redirect URI + post-flow redirects. */
export function appBaseUrl(): string {
  return publicAppUrl() ?? "http://localhost:3000";
}

function calendarRedirectUri(): string {
  return relayRedirectUri(process.env, "recall.calendar-google", `${appBaseUrl()}/api/calendar/callback`);
}

function stateSecret(): string {
  // Same precedence as the token-encryption key (lib/crypto-core.ts): prefer
  // CALENDAR_TOKEN_KEY, fall back to AUTH_SECRET. These MUST match — a mismatch
  // silently used different secrets for state-signing vs. token encryption.
  const s = process.env.CALENDAR_TOKEN_KEY || process.env.AUTH_SECRET;
  if (!s) throw new Error("CALENDAR_TOKEN_KEY or AUTH_SECRET is required to sign calendar OAuth state");
  return s;
}

/** The seal on a push channel's name (lib/calendar-push.ts): the state's secret, for a payload no state can be. */
export function sealPushChannel(channelId: string): string {
  return hmacSigner(stateSecret())(`calendar-push:${channelId}`);
}

/** What a verified state tells the callback: who started the flow, and with whom. */
export interface CalendarOAuthState {
  userId: string;
  provider: CalendarProvider;
  /** Set when the flow began on the Booking view (which is where it returns). */
  next?: "booking";
}

/**
 * Sign `{userId, provider, ts, nonce}` so the callback can verify the flow it
 * started — and know which provider issued the code it is holding.
 *
 * The provider rides in the signed state rather than in a callback query
 * parameter on purpose. Both providers come back to the *same* redirect URI,
 * so an unsigned `?provider=` would let anyone who obtained a code from one
 * IdP present it for exchange against the other's client credentials. Under
 * the HMAC it is a claim the app made about a flow it started, which is the
 * same standing the `u` claim has always had.
 */
export function signState(userId: string, provider: CalendarProvider, next?: "booking"): string {
  return signOAuthState({ u: userId, p: provider, ...(next ? { r: next } : {}) }, hmacSigner(stateSecret()), randomBytes(8).toString("base64url"));
}

/**
 * Verify a returned state; returns the user and provider if valid & fresh
 * (< 10 min), else null.
 *
 * Two deliberate asymmetries in how `p` is read:
 * - **Missing reads as `"google"`.** A consent flow started by the previous
 *   image carries no `p` at all, and during a rolling deploy its callback
 *   lands on the new one. Every such state was a Google flow, so honouring it
 *   completes the connection instead of bouncing the user to `?calendar=error`
 *   for a version skew they did not cause.
 * - **Unrecognised returns null.** A `p` we do not know is not a provider
 *   choice, it is a state we did not shape — fail closed rather than falling
 *   back to a default and exchanging a code somewhere the user never went.
 */
export function verifyState(state: string | null): CalendarOAuthState | null {
  const claims = verifyOAuthState(state, hmacSigner(stateSecret()), 10 * 60_000);
  if (!claims) return null;
  // `r` is where the flow returns to. Not `n`: that key is the state's own nonce.
  const { u, p, r } = claims;
  if (typeof u !== "string") return null;
  if (p === undefined) return { userId: u, provider: "google" };
  if (typeof p !== "string" || !(CALENDAR_PROVIDERS as readonly string[]).includes(p)) return null;
  return {
    userId: u,
    provider: p as CalendarProvider,
    ...(r === "booking" ? { next: r } : {}),
  };
}

export function buildConsentUrl(
  state: string,
  opts: { booking?: boolean } = {}
): string {
  return relayAuthorizeUrl(process.env, "recall.calendar-google", authorizeUrl({
    endpoint: GOOGLE_AUTHORIZE_ENDPOINT,
    clientId: googleConfig()?.clientId ?? "",
    redirectUri: calendarRedirectUri(),
    scopes: googleScopes(opts),
    state,
    extra: {
      access_type: "offline", // we need a refresh token to poll while the user is away
      prompt: "consent", // force a refresh token even on re-connect
      include_granted_scopes: "true",
    },
  }));
}

/** A token endpoint that hangs would otherwise hold the sync for minutes. */
const TOKEN_TIMEOUT_MS = 15_000;

function googleClient() {
  const config = googleConfig();
  if (!config) throw new Error("Google is not configured (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET)");
  return googleOAuthClient(config, { timeoutMs: TOKEN_TIMEOUT_MS });
}

export interface ExchangedTokens {
  refreshToken: string;
  accessToken: string;
  tokenExpiry: string;
  email: string | null;
  /**
   * Scopes Google actually granted (parsed from the token response). The user
   * may check/uncheck scopes on the consent screen, so we persist what we got
   * — not what we asked for — and the app checks this list before hitting a
   * scoped endpoint like People API.
   */
  grantedScopes: string[];
}

export async function exchangeCode(code: string): Promise<ExchangedTokens> {
  const tok = await exchangeAuthorizationCode(googleClient(), code);
  if (!tok.refreshToken) {
    throw new Error("Google did not return a refresh token (revoke prior access and retry)");
  }
  return {
    refreshToken: tok.refreshToken,
    accessToken: tok.accessToken,
    tokenExpiry: tok.tokenExpiry,
    email: emailFromIdToken(tok.idToken, ["email"]),
    grantedScopes: tok.grantedScopes,
  };
}

/**
 * Exchange the stored refresh token for a fresh access token.
 *
 * Google does NOT rotate: the same refresh token keeps working, so nothing
 * comes back for the caller to persist beyond the access half. Exported under
 * a provider-qualified name because `lib/calendar-provider.ts` is where the
 * two providers' refreshes are dispatched between.
 */
export async function refreshGoogleAccessToken(
  refreshToken: string
): Promise<{ accessToken: string; tokenExpiry: string }> {
  const tok = await refreshAuthorizationToken(googleClient(), refreshToken);
  return { accessToken: tok.accessToken, tokenExpiry: tok.tokenExpiry };
}

interface GCalEvent {
  id: string;
  iCalUID?: string;
  status?: string;
  eventType?: string;
  transparency?: string;
  created?: string;
  updated?: string;
  /** Google's per-event privacy flag: "default" | "public" | "private" | "confidential". */
  visibility?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  hangoutLink?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  organizer?: { email?: string; displayName?: string; self?: boolean };
  attendees?: {
    email?: string;
    displayName?: string;
    responseStatus?: string;
    self?: boolean;
  }[];
}

/**
 * Did the organizer mark this event private on their own calendar?
 *
 * Google reports four values (`default`, `public`, `private`, `confidential`)
 * and omits the field entirely on most events. Only the two that mean "don't
 * show this to my colleagues" map to `true`; everything else — including a
 * missing field or a value Google adds later — reads as `false`, so a shape we
 * don't recognize can never make an event look more private than it is.
 */
function organizerPrivateOf(e: GCalEvent): boolean {
  const v = e.visibility?.toLowerCase();
  return v === "private" || v === "confidential";
}

function meetUrlOf(e: GCalEvent): string | null {
  if (e.hangoutLink) return e.hangoutLink;
  const vid = e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video");
  if (vid?.uri) return vid.uri;
  return meetingUrlInText(e.location) ?? meetingUrlInText(e.description);
}

/**
 * Events on the user's primary calendar that have a Meet link, inside the
 * window the caller asks for (`lookbehindDays` back, `lookaheadDays` forward —
 * schedule by default, history when asked) — plus cancelled instances in that
 * same window (via `showDeleted: true`), so the sync engine can flip an
 * already-imported row to `cancelled` instead of only ever learning about
 * cancellations by an event silently disappearing from the feed.
 *
 * Cancelled entries are Google "tombstones": they may be missing
 * `start.dateTime`, a conference link, or even `summary`. Rather than skip
 * them (as before), they're emitted as minimal stubs — the sync planner only
 * reads `id` + `status` off them, so the rest of the shape is best-effort for
 * logging/debugging, not a contract.
 */
export async function listUpcomingMeetEvents(
  accessToken: string,
  ownDomain: string,
  opts: ListUpcomingMeetEventsOptions = {}
): Promise<ListUpcomingMeetEventsResult> {
  const lookaheadDays = opts.lookaheadDays ?? 7;
  const lookbehindDays = opts.lookbehindDays ?? 0;
  const now = Date.now();
  // Google cuts `timeMin` on event END and `timeMax` on event START, so a call
  // running right now sits inside BOTH a lookahead and a lookbehind window.
  // Callers that fetch both must de-dupe on event id.
  const timeMin = lookbehindDays > 0 ? now - lookbehindDays * 24 * 60 * 60_000 : now - 60_000;
  const out: UpcomingEvent[] = [];
  const all: CalendarEvent[] = [];
  // Walk pages until the window is exhausted or MAX_PAGES runs out. A month of
  // history doesn't fit in one 250-event page for anyone with a busy calendar,
  // and a silently short read here reads downstream as "these meetings don't
  // exist" - the exact hole this window was widened to close.
  const { items, truncated } = await googleListEventsAll(
    accessToken,
    {
      timeMin: new Date(timeMin).toISOString(),
      timeMax: new Date(now + lookaheadDays * 24 * 60 * 60_000).toISOString(),
      maxResults: 250,
      showDeleted: true,
    },
    { maxPages: MAX_PAGES },
    { signal: opts.signal },
  );
  for (const e of items as GCalEvent[]) {
    const event = upcomingOf(e, ownDomain);
    if (event) out.push(event);
    const own = NOT_AN_EVENT.has(e.eventType ?? "") ? null : calendarEventOf(e, ownDomain);
    if (own) all.push(own);
  }
  // A leftover token means the window had more than MAX_PAGES could carry.
  return { events: out, all, truncated };
}

/** One event of the primary calendar wherever it is in time; null when it is gone or is no call. */
export async function findMeetEvent(accessToken: string, ownDomain: string, eventId: string, signal?: AbortSignal): Promise<UpcomingEvent | null> {
  return upcomingOf((await googleGetEvent(accessToken, "primary", eventId, { signal })) as GCalEvent, ownDomain);
}

/** Google's event as the sync reads it; null for one that is no call (all-day, or without a link). */
function upcomingOf(e: GCalEvent, ownDomain: string): UpcomingEvent | null {
  if (e.status === "cancelled") {
    // Minimal stub, see listUpcomingMeetEvents. dateTime values are
    // UTC-normalized like confirmed events; date-only (all-day) stays as-is.
    return {
      id: e.id,
      status: "cancelled",
      title: e.summary?.trim() || "Meeting",
      meetingUrl: meetUrlOf(e) ?? "",
      start: e.start?.dateTime ? toUtcIso(e.start.dateTime) : e.start?.date ?? "",
      hasExternalGuest: false,
      organizerPrivate: organizerPrivateOf(e),
    };
  }
  const start = e.start?.dateTime; // skip all-day events (date only)
  const url = meetUrlOf(e);
  if (!start || !url) return null;
  const domain = ownDomain.toLowerCase();
  return {
    id: e.id,
    status: "confirmed",
    title: e.summary?.trim() || "Meeting",
    meetingUrl: url,
    start: toUtcIso(start),
    end: e.end?.dateTime ? toUtcIso(e.end.dateTime) : undefined,
    organizer: e.organizer?.email ? { email: e.organizer.email, self: !!e.organizer.self } : undefined,
    hasExternalGuest: (e.attendees ?? []).some((a) => a.email && !a.email.toLowerCase().endsWith(`@${domain}`)),
    attendees: mapAttendees(e.attendees, ownDomain),
    organizerPrivate: organizerPrivateOf(e),
  };
}

/**
 * Every event on the user's primary calendar in [fromISO, toISO), whether or
 * not it has a Meet link and whether or not it's all-day. What booking reads
 * for busy time; the sync helper above stays narrow on purpose.
 */
export async function listAllUpcomingEvents(
  accessToken: string,
  ownDomain: string,
  opts: ListAllUpcomingEventsOptions
): Promise<CalendarEvent[]> {
  const data = (await googleListEventsPage(accessToken, {
    timeMin: opts.fromISO,
    timeMax: opts.toISO,
    maxResults: opts.maxResults ?? 250,
  })) as { items?: GCalEvent[] };
  const out = ((data.items ?? []) as GCalEvent[]).flatMap((e) => calendarEventOf(e, ownDomain) ?? []);
  out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  return out;
}

/** Google puts these on the calendar itself; nobody meets at one. */
const NOT_AN_EVENT = new Set(["birthday", "workingLocation"]);

/** Google's event as the person's own calendar shows it; null for a cancelled one. */
function calendarEventOf(e: GCalEvent, ownDomain: string): CalendarEvent | null {
  if (e.status === "cancelled") return null;
  // Same UTC normalization as upcomingOf, so the two reads agree on when an
  // event starts. All-day date-only values stay untouched.
  const start = e.start?.dateTime ? toUtcIso(e.start.dateTime) : e.start?.date;
  const end = e.end?.dateTime ? toUtcIso(e.end.dateTime) : e.end?.date;
  if (!start || !end) return null;
  return {
    id: e.id,
    iCalUID: e.iCalUID,
    title: e.summary?.trim() || "Untitled",
    start,
    end,
    htmlLink: e.htmlLink ?? "",
    description: e.description,
    location: e.location,
    organizer: {
      email: e.organizer?.email ?? "",
      displayName: e.organizer?.displayName,
      self: !!e.organizer?.self,
    },
    attendees: mapAttendees(e.attendees, ownDomain),
    meetingUrl: meetUrlOf(e) ?? undefined,
    isAllDay: !!e.start?.date && !e.start?.dateTime,
    status: e.status === "tentative" ? "tentative" : "confirmed",
    busy: e.transparency !== "transparent",
    private: organizerPrivateOf(e),
    createdAt: e.created ? toUtcIso(e.created) : undefined,
    changedAt: e.updated ? toUtcIso(e.updated) : undefined,
  };
}
