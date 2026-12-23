import { relayAuthorizeUrl, relayRedirectUri } from "@codefox/shared/integrations/relay.ts";
import "server-only";
import { isOrgEmail } from "./attendees";
import { canonicalSuiteFacts } from "@codefox/shared/env/suite";
import {
  microsoftAuthorizeEndpoint,
  microsoftConnectConfig,
  microsoftOAuthClient,
} from "@codefox/shared/integrations/config";
import { NO_RETRY } from "@codefox/shared/integrations/api";
import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { GRAPH_BASE, GRAPH_ORIGIN, GRAPH_PREFER, graphAll, graphJson, graphMe } from "@codefox/shared/integrations/graph-api";
import { microsoftScopesFor, type MicrosoftFeature } from "@codefox/shared/integrations/scopes";
import {
  authorizeUrl,
  exchangeCode as exchangeAuthorizationCode,
  refreshAccessToken as refreshAuthorizationToken,
  type OAuthClient,
  clientCredentialsToken,
} from "@codefox/shared/integrations/oauth";
import {
  emailFromIdToken,
  mapAttendees,
  meetingUrlInText,
  toUtcIso,
  type CalendarEvent,
  type CalendarEventResponseStatus,
  type ListAllUpcomingEventsOptions,
  type ListUpcomingMeetEventsOptions,
  type ListUpcomingMeetEventsResult,
  type RawAttendee,
  type UpcomingEvent,
} from "./calendar-shared";
import { publicAppUrl } from "./deployment";

/**
 * Microsoft 365 plumbing for bot auto-join: the Entra ID (Azure AD) OAuth
 * consent/exchange/refresh dance and reading a user's upcoming events out of
 * Microsoft Graph. The Google twin is `lib/calendar.ts`; the DTOs and mapping
 * helpers both build live in `lib/calendar-shared.ts`.
 *
 * This module imports `./calendar-shared` and `./attendees` and NOTHING from
 * `./calendar`. The two provider modules are siblings, not a base and an
 * override — `lib/calendar-provider.ts` is the only file that imports both.
 *
 * Exports (the Google module's public shape, provider-branded):
 * `microsoftOAuthConfigured`, `buildMicrosoftConsentUrl`, `exchangeMicrosoftCode`,
 * `refreshMicrosoftAccessToken`, `listUpcomingMeetEventsMicrosoft`,
 * `listAllUpcomingEventsMicrosoft`, and `graphUtcIso` (exported for its own unit
 * tests — see the timezone note below).
 *
 * ## App registration — the two failures an operator will actually hit
 *
 * The authority defaults to `/organizations`, NOT `/common` (which also admits
 * personal outlook.com accounts, whose `onlineMeeting` payloads differ and which
 * `ALLOWED_EMAIL_DOMAINS` cannot reason about) and NOT the tenant GUID (a
 * self-hoster who never set `AUTH_MICROSOFT_TENANT` should not be locked to a
 * directory they never chose).
 *
 *  - **AADSTS50020** — a user from an outside tenant signing in against a
 *    *single-tenant* app registration. The registration must be created as
 *    "Accounts in any organizational directory" for `/organizations` to work.
 *  - **AADSTS65001 / AADSTS90094** — consent required / admin consent required.
 *    Delegated `Calendars.Read` and `User.Read` are user-consentable, so no
 *    admin consent is needed *unless* the tenant has disabled user consent.
 *
 * Entra puts the code in the error body verbatim, so every throw below appends
 * `await resp.text()` rather than summarising it — the operator pastes the code
 * into a search box and gets Microsoft's own page.
 *
 * ## Design decisions recorded here so they are not re-litigated
 *
 *  - **`/me/calendarView`, not `/me/events`.** calendarView expands recurrences
 *    into instances — the analogue of Google's `singleEvents=true`. `/me/events`
 *    returns series masters and would push recurrence expansion into our code.
 *  - **No delta tokens.** Graph's `/delta` would give real cancellation
 *    tombstones, but at the cost of a new per-connection column, a new
 *    resync-on-410 path and new state to get wrong. Cancellation is covered
 *    without it: an organizer-cancelled meeting stays on the attendee's calendar
 *    with `isCancelled: true` (the common case, emitted as a stub exactly like
 *    Google's tombstones), and a hard-deleted event simply vanishes from
 *    calendarView, which the sync planner's disappearance-cancel already
 *    handles. That second half is only sound while `truncated === false`, which
 *    is why `truncated` is reported honestly below.
 *  - **Id invariant: a Graph event id must never contain a `:`.**
 *    `lib/sync-plan.ts` splits `Meeting.calendarEventId` (`${id}:${startISO}`)
 *    on the FIRST colon, so a colon inside the id would truncate it and break
 *    dedupe. Graph ids are base64url-ish (`AAMkAG...=`) and contain none.
 */

/**
 * Pages of 250 events the sync read will walk before giving up and reporting
 * `truncated`. Same budget as the Google module, for the same reason: eight
 * pages cover a heavily-booked month without letting one pathological account
 * hold a sync tick open indefinitely.
 */
const MAX_PAGES = 8;

/**
 * `/me/calendarView` on a delegated token; `/users/{mailbox}/calendarView` on
 * the org calendar's app-only token, which has no `/me` to resolve.
 */
function calendarViewEndpoint(mailbox?: string): string {
  return `${ownerEndpoint(mailbox)}/calendarView`;
}

function ownerEndpoint(mailbox?: string): string {
  return mailbox ? `${GRAPH_BASE}/users/${encodeURIComponent(mailbox)}` : `${GRAPH_BASE}/me`;
}

/**
 * `offline_access` is Entra's analogue of Google's `access_type=offline` and is
 * the only thing that yields a refresh token. `User.Read` is requested for one
 * reason only: the `/me` fallback below, which is what makes the stored account
 * email — and therefore the org domain the auto-join rules key on — correct for
 * a B2B guest whose id_token carries a `#EXT#` UPN.
 */
/**
 * Calendar, plus the one write scope for a person turning booking links on
 * (lib/booking.ts).
 */
function microsoftScopes(opts: { booking?: boolean }): string[] {
  const features: MicrosoftFeature[] = ["calendar"];
  if (opts.booking) features.push("calendarBooking");
  return microsoftScopesFor(features);
}

/**
 * The fields the two reads below actually consume. Graph returns a large event
 * by default (including the full HTML body on every row), so naming them keeps
 * a 250-event page from being megabytes of markup we throw away.
 */
const SELECT =
  "id,iCalUId,subject,start,end,isAllDay,isCancelled,webLink,body,bodyPreview,location,onlineMeeting,onlineMeetingUrl,organizer,attendees,sensitivity,responseStatus,showAs,createdDateTime,lastModifiedDateTime";

/**
 * Arctic's Microsoft client under the suite's names: `ENTRA_CLIENT_*` when a box has them, else the
 * `AUTH_MICROSOFT_*` this calendar connect has always read (`SUITE_FACT_SPELLINGS`). The authority is the
 * pinned tenant (`MICROSOFT_TENANT`, else `AUTH_MICROSOFT_TENANT`), else `organizations`.
 */
function microsoftConfig() {
  return microsoftConnectConfig(
    {
      ...canonicalSuiteFacts("recall", process.env),
      MICROSOFT_TENANT: process.env.MICROSOFT_TENANT || process.env.AUTH_MICROSOFT_TENANT,
    },
    calendarRedirectUri(),
  );
}

export function microsoftOAuthConfigured(): boolean {
  return microsoftConfig() !== null;
}

/**
 * Deliberately a copy of `lib/calendar.ts#appBaseUrl`, not an import: that
 * module is the Google provider and this one must not depend on it. The two
 * MUST stay identical — both providers redirect to the SAME
 * `/api/calendar/callback` URI (the provider rides in the signed state), so a
 * divergence here would produce a redirect_uri that is registered with one IdP
 * and not the other. Both resolve through `publicAppUrl` for that reason.
 */
function calendarRedirectUri(): string {
  const base = publicAppUrl() ?? "http://localhost:3000";
  return relayRedirectUri(process.env, "recall.calendar-microsoft", `${base}/api/calendar/callback`);
}

export function buildMicrosoftConsentUrl(state: string, opts: { booking?: boolean } = {}): string {
  const c = microsoftConfig();
  if (!c) throw new Error("Microsoft is not configured (ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET, or AUTH_MICROSOFT_ID and AUTH_MICROSOFT_SECRET)");
  return relayAuthorizeUrl(process.env, "recall.calendar-microsoft", authorizeUrl({
    endpoint: microsoftAuthorizeEndpoint(c.tenantSegment),
    clientId: c.clientId,
    redirectUri: c.redirectUri,
    scopes: microsoftScopes(opts),
    state,
  }));
}

export const microsoftClientId = (): string | null => microsoftConfig()?.clientId ?? null;

function microsoftClient(): OAuthClient {
  const config = microsoftConfig();
  if (!config) throw new Error("Microsoft is not configured (ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET, or AUTH_MICROSOFT_ID and AUTH_MICROSOFT_SECRET)");
  // A token endpoint that hangs would otherwise hold the sync for minutes.
  return microsoftOAuthClient(config, { timeoutMs: 15_000 });
}

export interface MicrosoftExchangedTokens {
  refreshToken: string;
  accessToken: string;
  tokenExpiry: string;
  email: string | null;
  /**
   * Structurally the same field as `ExchangedTokens.grantedScopes` in the
   * Google module, but the vocabulary differs: Entra echoes SHORT names
   * (`Calendars.Read`), never the full URLs Google returns. That is exactly why
   * every `grantedScopes.includes(DIRECTORY_SCOPE)` gate in the app fails safe
   * on a Microsoft row — no Graph scope string can ever equal a Google one.
   */
  grantedScopes: string[];
}

export async function exchangeMicrosoftCode(code: string): Promise<MicrosoftExchangedTokens> {
  // The status leads a refusal's message because `events/route.ts#detectRateLimit` string-matches it; the raw
  // body follows because it carries the AADSTS code (50020 / 65001 / 90094, see the header) an operator can search.
  const tok = await exchangeAuthorizationCode(microsoftClient(), code);
  if (!tok.refreshToken) {
    throw new Error("Microsoft token exchange returned no refresh token (200): offline_access was not granted");
  }
  return {
    refreshToken: tok.refreshToken,
    accessToken: tok.accessToken,
    tokenExpiry: tok.tokenExpiry,
    email: await accountEmail(tok.idToken, tok.accessToken),
    grantedScopes: tok.grantedScopes,
  };
}

/**
 * Refresh an access token. **Entra rotates the refresh token**: the response
 * carries a new one and the old one dies, so `refreshToken` comes back as an
 * optional third field for the caller to persist. Dropping it leaves every
 * Microsoft connection silently dead at roughly 90 days — the point at which
 * the original refresh token's inactivity window expires.
 */
export async function refreshMicrosoftAccessToken(
  refreshToken: string
): Promise<{ accessToken: string; tokenExpiry: string; refreshToken?: string }> {
  const tok = await refreshAuthorizationToken(microsoftClient(), refreshToken);
  return { accessToken: tok.accessToken, tokenExpiry: tok.tokenExpiry, refreshToken: tok.refreshToken };
}

/**
 * Is the org calendar switched on? It reads every member's calendar with the
 * tenant's APPLICATION `Calendars.Read`, so it needs a real tenant: the
 * client-credentials grant has no meaning against `organizations`/`common`,
 * and an app permission is only ever consented inside one directory.
 */
export function microsoftOrgCalendarConfigured(): boolean {
  const tenant = (microsoftConfig()?.tenantSegment ?? "").trim().toLowerCase();
  return (
    process.env.AUTH_MICROSOFT_ORG_CALENDAR === "on" &&
    tenant !== "" &&
    !["organizations", "common", "consumers"].includes(tenant)
  );
}

let appToken: { token: string; expiresAt: number } | null = null;

/**
 * An app-only Graph token (client credentials), cached in memory until a
 * minute before it expires. Never persisted: it is the tenant's key to every
 * consented mailbox, and minting a new one costs one request.
 */
export async function microsoftAppAccessToken(): Promise<string> {
  if (appToken && appToken.expiresAt - Date.now() > 60_000) return appToken.token;
  const tok = await clientCredentialsToken(microsoftClient(), `${GRAPH_ORIGIN}/.default`);
  appToken = { token: tok.accessToken, expiresAt: new Date(tok.tokenExpiry).getTime() };
  return tok.accessToken;
}

/**
 * Can the app read this mailbox's calendar? 404 is an address with no mailbox
 * in the tenant (a guest, a Codefox operator); 403 is a mailbox outside the
 * Exchange ApplicationAccessPolicy the tenant scoped the app to. Both are a
 * plain "no" — the tenant's own boundary, honoured rather than reported.
 * Anything else throws, so a Graph outage never reads as "nobody has a mailbox".
 */
export async function microsoftMailboxReadable(mailbox: string): Promise<boolean> {
  try {
    await graphJson(await microsoftAppAccessToken(), `${GRAPH_BASE}/users/${encodeURIComponent(mailbox)}/calendar?$select=id`, GRAPH_PREFER.calendar, { timeoutMs: 10_000, retry: NO_RETRY });
    return true;
  } catch (err) {
    if (err instanceof ProviderApiError && (err.status === 404 || err.status === 403)) return false;
    throw err;
  }
}

/**
 * The connected account's email address. Entra is inconsistent about which
 * claim carries it — `email` is only present when the tenant populates the
 * mail attribute, so `preferred_username` and `upn` are the realistic fallbacks
 * — and for a B2B guest none of them may be there at all. Graph `/me` is asked
 * FIRST and the claims are the fallback, not the other way round; that is the
 * sole reason `User.Read` is requested.
 *
 * Best-effort by design: `null` is what the callback already handles (it falls
 * back to the signed-in session email), and a Graph hiccup must not fail an
 * otherwise-successful OAuth round-trip.
 */
async function accountEmail(idToken: string | undefined, accessToken: string): Promise<string | null> {
  // `/me` FIRST, and `mail` before `userPrincipalName`. This ordering is a
  // correctness requirement, not a preference: `mail` is the address Graph puts
  // in `attendees[].emailAddress.address`, and self-identification is decided by
  // matching this stored value against those rows. An id_token that carries a UPN
  // differing from the primary SMTP address (or no claim at all, sending the
  // callback to the Arctic sign-in email) leaves every attendee unmatched —
  // including the owner's own row, which then counts as an org peer and
  // auto-shares meetings that should stay private. One Graph call on connect is
  // cheap insurance against a visibility mistake that is permanent once made.
  try {
    // A refusal (403 from conditional access, 429 throttling, 5xx) falls THROUGH to the claims rather than
    // returning null: the callback's `tok.email || ctx.email` fallback would store the Arctic sign-in
    // address, which matches no attendee row at all. The shared `/me` read is already best-effort.
    const fromGraph = await graphMe(accessToken);
    if (fromGraph) return fromGraph;
  } catch {
    // Fall through to the id_token claims: a Graph hiccup must not fail an otherwise-successful round-trip.
  }
  return emailFromIdToken(idToken, ["email", "preferred_username", "upn"]);
}

interface GraphDateTime {
  /** ISO-ish local time with NO zone designator, e.g. `2026-09-09T11:00:00.0000000`. */
  dateTime: string;
  /** Windows or IANA zone name. `Prefer: outlook.timezone="UTC"` makes this `UTC`. */
  timeZone?: string;
}

/**
 * Normalize a Graph `dateTimeTimeZone` to canonical UTC ISO.
 *
 * **This is the sharpest correctness trap in the Microsoft path.** Graph does
 * not return an offset — it returns a bare wall-clock string plus a separate
 * `timeZone` field:
 *
 *     { dateTime: "2026-09-09T11:00:00.0000000", timeZone: "UTC" }
 *
 * `Date.parse` reads a zone-less ISO string as LOCAL time, so on any server not
 * running in UTC that value would silently land hours away from the truth, and
 * every downstream invariant breaks at once: `lib/db.ts`'s SQL windows
 * string-compare the TEXT `started_at` column against Z-suffixed bounds,
 * `Meeting.calendarEventId` embeds the start, `lib/calendar-merge.ts` pairs an
 * event to its meeting on `${id}:${start}`, and the `join_slot` partial unique
 * index buckets on it. A wrong hour here is not a display bug.
 *
 * So: a `timeZone` that is present and is not UTC is a **throw**, not a guess.
 * Every request below sends `Prefer: outlook.timezone="UTC"`, so a non-UTC zone
 * means Graph did not honour the header and the only honest response is a loud
 * failure — a silently hours-off `started_at` would have the bot dial into an
 * empty room and record nothing.
 *
 * Otherwise the string is given the `Z` it is missing and handed to the shared
 * `toUtcIso`, so the canonical output shape and the unparsable-input fallback
 * are literally the same code path Google's events go through.
 *
 * All-day values never reach here — `graphDate` slices them to date-only first,
 * matching the date-only `start.date` Google emits for the same event.
 */
export function graphUtcIso(dt: GraphDateTime): string {
  const zone = dt.timeZone?.trim();
  if (zone && zone.toUpperCase() !== "UTC") {
    throw new Error(
      `Microsoft Graph returned a non-UTC event time (timeZone=${zone}); the outlook.timezone="UTC" Prefer header was not honoured`
    );
  }
  const raw = dt.dateTime;
  // Only append the designator when the value genuinely lacks one — an input
  // that already carries `Z` or `±hh:mm` must be normalized, never suffixed twice.
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw}Z`;
  return toUtcIso(zoned);
}

/**
 * A start/end value in the shape the DTOs expect: date-only for an all-day
 * event, canonical UTC ISO otherwise. Graph reports an all-day event as
 * midnight (`2026-09-09T00:00:00.0000000`) rather than Google's date-only
 * `date`, and every all-day consumer downstream branches on the 10-character
 * form — so slice rather than normalize.
 */
function graphDate(dt: GraphDateTime | undefined, isAllDay: boolean | undefined): string | undefined {
  if (!dt?.dateTime) return undefined;
  if (isAllDay) return dt.dateTime.slice(0, 10);
  return graphUtcIso(dt);
}

interface GraphEmailAddress {
  name?: string;
  address?: string;
}

interface GraphEvent {
  id: string;
  iCalUId?: string;
  subject?: string;
  start?: GraphDateTime;
  end?: GraphDateTime;
  isAllDay?: boolean;
  isCancelled?: boolean;
  webLink?: string;
  body?: { contentType?: string; content?: string };
  bodyPreview?: string;
  location?: { displayName?: string };
  onlineMeeting?: { joinUrl?: string };
  onlineMeetingUrl?: string;
  organizer?: { emailAddress?: GraphEmailAddress };
  attendees?: { emailAddress?: GraphEmailAddress; status?: { response?: string } }[];
  /** "free" | "tentative" | "busy" | "oof" | "workingElsewhere". */
  showAs?: string;
  createdDateTime?: string;
  lastModifiedDateTime?: string;
  /** "normal" | "personal" | "private" | "confidential". */
  sensitivity?: string;
  /** The SIGNED-IN user's own RSVP for this event. */
  responseStatus?: { response?: string };
}

interface GraphPage {
  value?: GraphEvent[];
  /** Absolute URL — Graph builds it, we follow it verbatim. */
  "@odata.nextLink"?: string;
}

/**
 * Did the organizer mark this event private on their own calendar?
 *
 * Graph reports `normal | personal | private | confidential`. Only `normal` and
 * a missing value read as `false`; **everything else, `personal` included, reads
 * as `true`**. That is the reverse of the Google module's defaulting rule, and
 * deliberately so: `organizerPrivate` feeds `decideAutoShare`, where `true`
 * means "keep it private", so the safe direction for a value we do not
 * recognize is MORE private, not less.
 */
function organizerPrivateOf(e: GraphEvent): boolean {
  const s = e.sensitivity?.trim().toLowerCase();
  if (!s) return false;
  return s !== "normal";
}

/**
 * Graph puts a Teams join URL in `onlineMeeting.joinUrl` for a meeting it
 * organized, `onlineMeetingUrl` on older/forwarded rows, and nowhere at all for
 * a Zoom/Meet invite pasted into the location or body. `meetingUrlInText` is
 * reused verbatim for those last two: its regex stops at the closing quote of
 * an HTML `href`, decodes `&amp;`, strips trailing punctuation and validates the
 * host through `detectPlatform` — it was written for exactly this shape.
 */
function meetingUrlOf(e: GraphEvent): string | null {
  if (e.onlineMeeting?.joinUrl) return e.onlineMeeting.joinUrl;
  if (e.onlineMeetingUrl) return e.onlineMeetingUrl;
  return meetingUrlInText(e.location?.displayName) ?? meetingUrlInText(e.body?.content);
}

/**
 * Graph's attendee response vocabulary, folded onto the four values the DTOs
 * speak. `organizer` becomes `accepted` because Google marks the organizer's own
 * attendee row accepted and the auto-join rules already read it that way;
 * `none`, `notResponded` and anything unrecognized read as `needsAction`.
 */
function graphResponseStatus(response: string | undefined): CalendarEventResponseStatus {
  switch (response?.trim().toLowerCase()) {
    case "accepted":
      return "accepted";
    case "declined":
      return "declined";
    case "tentativelyaccepted":
      return "tentative";
    case "organizer":
      return "accepted";
    default:
      return "needsAction";
  }
}

/**
 * Reshape Graph attendee rows onto `RawAttendee` so the shared `mapAttendees`
 * can do the org-membership and self work.
 *
 * The signed-in user's own row takes its status from the EVENT-level
 * `responseStatus.response`, which is the authoritative RSVP — the attendee
 * collection reports what the organizer's copy of the meeting knows, which lags.
 *
 * Known limitation: in a tenant where the stored account email is a UPN that
 * differs from the primary SMTP address, no attendee row matches `selfEmail`,
 * so nothing is upgraded and the user's own row keeps the collection's value.
 * `decideAutoJoin` already tolerates a missing RSVP as "no answer yet".
 *
 * `self` is deliberately left unset: `mapAttendees` decides it by
 * case-insensitive email equality, because Graph has no `self` flag to carry.
 */
function rawAttendeesOf(e: GraphEvent, selfEmail: string | undefined): RawAttendee[] {
  const self = selfEmail?.trim().toLowerCase();
  const own = e.responseStatus?.response ? graphResponseStatus(e.responseStatus.response) : undefined;
  const out: RawAttendee[] = [];
  for (const a of e.attendees ?? []) {
    const email = a.emailAddress?.address;
    const isSelf = !!self && !!email && email.toLowerCase() === self;
    out.push({
      email,
      displayName: a.emailAddress?.name,
      responseStatus: isSelf && own ? own : graphResponseStatus(a.status?.response),
    });
  }
  return out;
}

function organizerOf(e: GraphEvent, selfEmail: string | undefined): { email: string; self: boolean } | undefined {
  const email = e.organizer?.emailAddress?.address;
  if (!email) return undefined;
  const self = selfEmail?.trim().toLowerCase();
  return { email, self: !!self && email.toLowerCase() === self };
}

/**
 * Events on the user's calendar that carry a meeting link, inside the window the
 * caller asks for (`lookbehindDays` back, `lookaheadDays` forward) — plus
 * cancelled instances in that same window, so the sync engine can flip an
 * already-imported row to `cancelled`.
 *
 * The Google twin gets cancellations from `showDeleted=true` tombstones. Graph
 * has no such parameter: an organizer-cancelled meeting stays on the attendee's
 * calendar carrying `isCancelled: true`, and that is what is emitted here as the
 * same minimal stub Google emits — the sync planner reads only `id` + `status`
 * off it, so the rest is best-effort for logging, not a contract.
 *
 * `selfEmail` is the connected account's address: Graph does not flag the
 * signed-in user's own attendee or organizer row, so identity is decided by
 * email comparison. `ownDomain` is the org domain the external/internal
 * auto-join rules key on.
 */
export async function listUpcomingMeetEventsMicrosoft(
  accessToken: string,
  ownDomain: string,
  selfEmail: string | undefined,
  opts: ListUpcomingMeetEventsOptions = {},
  mailbox?: string
): Promise<ListUpcomingMeetEventsResult> {
  const lookaheadDays = opts.lookaheadDays ?? 7;
  const lookbehindDays = opts.lookbehindDays ?? 0;
  const now = Date.now();
  // Same arithmetic as the Google read: a bare schedule fetch keeps a 60s
  // lookbehind so a call that started moments ago is still caught, while an
  // explicit lookbehind means "import this much history".
  const from = lookbehindDays > 0 ? now - lookbehindDays * 24 * 60 * 60_000 : now - 60_000;
  const to = now + lookaheadDays * 24 * 60 * 60_000;
  // Built by hand rather than with URLSearchParams: that would percent-encode
  // the `$` of every OData parameter name, and while Graph decodes it, the URL
  // stops being readable in a log or a test assertion.
  const query = [
    `startDateTime=${encodeURIComponent(new Date(from).toISOString())}`,
    `endDateTime=${encodeURIComponent(new Date(to).toISOString())}`,
    "$orderby=start/dateTime",
    "$top=250",
    `$select=${SELECT}`,
  ].join("&");

  const out: UpcomingEvent[] = [];
  const all: CalendarEvent[] = [];
  // `graphAll` follows each @odata.nextLink verbatim with the Prefer header resent, and refuses a link that is
  // not Graph's own: the next request carries the user's delegated bearer token and the URL arrives in a response
  // BODY. It throws rather than stop early, because a silent short read would report `truncated: false` and let
  // the planner cancel every meeting it never saw.
  const { items, truncated } = await graphAll<GraphEvent>(
    accessToken,
    `${calendarViewEndpoint(mailbox)}?${query}`,
    GRAPH_PREFER.calendar,
    { maxPages: MAX_PAGES },
    { signal: opts.signal },
  );
  for (const e of items) {
    const event = upcomingOf(e, ownDomain, selfEmail);
    if (event) out.push(event);
    const own = calendarEventOf(e, ownDomain, selfEmail);
    if (own) all.push(own);
  }
  // A leftover link means the window had more than MAX_PAGES could carry. This
  // must stay honest: the planner suppresses disappearance-based cancellation
  // for a truncated tick, because a short read cannot prove an event is gone.
  return { events: out, all, truncated };
}

/** One event of the calendar wherever it is in time; null when it is no call. The Google twin is `findMeetEvent`. */
export async function findMeetEventMicrosoft(
  accessToken: string,
  ownDomain: string,
  selfEmail: string | undefined,
  eventId: string,
  mailbox?: string,
  signal?: AbortSignal
): Promise<UpcomingEvent | null> {
  const url = `${ownerEndpoint(mailbox)}/events/${encodeURIComponent(eventId)}?$select=${SELECT}`;
  return upcomingOf(await graphJson<GraphEvent>(accessToken, url, GRAPH_PREFER.calendar, { signal }), ownDomain, selfEmail);
}

/** Graph's event as the sync reads it; null for one that is no call (all-day, or without a link). */
function upcomingOf(e: GraphEvent, ownDomain: string, selfEmail: string | undefined): UpcomingEvent | null {
  if (e.isCancelled) {
    // Minimal stub, see listUpcomingMeetEventsMicrosoft.
    return {
      id: e.id,
      status: "cancelled",
      title: e.subject?.trim() || "Meeting",
      meetingUrl: meetingUrlOf(e) ?? "",
      start: graphDate(e.start, e.isAllDay) ?? "",
      hasExternalGuest: false,
      organizerPrivate: organizerPrivateOf(e),
    };
  }
  // Skip all-day events on the flag, not on a missing `dateTime`: unlike
  // Google, Graph always sends a dateTime (midnight) for an all-day row.
  if (e.isAllDay) return null;
  const start = graphDate(e.start, false);
  const meetingUrl = meetingUrlOf(e);
  if (!start || !meetingUrl) return null;
  const attendees = rawAttendeesOf(e, selfEmail);
  return {
    id: e.id,
    status: "confirmed",
    title: e.subject?.trim() || "Meeting",
    meetingUrl,
    start,
    end: graphDate(e.end, false),
    organizer: organizerOf(e, selfEmail),
    hasExternalGuest: attendees.some((a) => a.email && !isOrgEmail(a.email, ownDomain)),
    attendees: mapAttendees(attendees, ownDomain, selfEmail),
    organizerPrivate: organizerPrivateOf(e),
  };
}

/**
 * Every event on the user's calendar in [fromISO, toISO), whether or not it has
 * a meeting link and whether or not it's all-day. What booking reads for
 * busy time; the sync helper above stays narrow on purpose. Like the Google twin,
 * this does not paginate — the caller's window is a few days of one calendar.
 */
export async function listAllUpcomingEventsMicrosoft(
  accessToken: string,
  ownDomain: string,
  selfEmail: string | undefined,
  opts: ListAllUpcomingEventsOptions,
  mailbox?: string
): Promise<CalendarEvent[]> {
  const query = [
    `startDateTime=${encodeURIComponent(opts.fromISO)}`,
    `endDateTime=${encodeURIComponent(opts.toISO)}`,
    "$orderby=start/dateTime",
    `$top=${opts.maxResults ?? 250}`,
    `$select=${SELECT}`,
  ].join("&");
  const data = await graphJson<GraphPage>(accessToken, `${calendarViewEndpoint(mailbox)}?${query}`, GRAPH_PREFER.calendar);
  const out = (data.value ?? []).flatMap((e) => calendarEventOf(e, ownDomain, selfEmail) ?? []);
  out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  return out;
}

/** Graph's event as the person's own calendar shows it; null for a cancelled one. */
function calendarEventOf(e: GraphEvent, ownDomain: string, selfEmail: string | undefined): CalendarEvent | null {
  if (e.isCancelled) return null;
  const isAllDay = !!e.isAllDay;
  const start = graphDate(e.start, isAllDay);
  const end = graphDate(e.end, isAllDay);
  if (!start || !end) return null;
  return {
    id: e.id,
    iCalUID: e.iCalUId,
    title: e.subject?.trim() || "Untitled",
    start,
    end,
    // Graph's `webLink` is the open-in-Outlook URL, the analogue of Google's
    // `htmlLink`, which is what the neutral DTO field is still named.
    htmlLink: e.webLink ?? "",
    // `bodyPreview` rather than `body.content`: it is the plain-text summary,
    // which is what `CalendarEvent.description` is rendered as. The HTML body
    // is fetched only so `meetingUrlOf` can dig a join link out of it.
    description: e.bodyPreview,
    location: e.location?.displayName,
    organizer: {
      email: e.organizer?.emailAddress?.address ?? "",
      displayName: e.organizer?.emailAddress?.name,
      self: organizerOf(e, selfEmail)?.self ?? false,
    },
    attendees: mapAttendees(rawAttendeesOf(e, selfEmail), ownDomain, selfEmail),
    meetingUrl: meetingUrlOf(e) ?? undefined,
    isAllDay,
    // Graph has no event-level tentative status: the nearest thing is the
    // signed-in user's RSVP, which is carried on the attendee rows instead.
    status: "confirmed",
    busy: e.showAs !== "free",
    private: organizerPrivateOf(e),
    createdAt: e.createdDateTime ? toUtcIso(e.createdDateTime) : undefined,
    changedAt: e.lastModifiedDateTime ? toUtcIso(e.lastModifiedDateTime) : undefined,
  };
}
