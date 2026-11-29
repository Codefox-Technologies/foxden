import "server-only";
import { OAuthNeedsReconnectError, freshAccessToken } from "@codefox/shared/integrations/oauth";
import { IcsFetchError, listAllUpcomingEventsIcs, listUpcomingMeetEventsIcs } from "./calendar-ics";
import {
  buildConsentUrl,
  calendarOAuthConfigured,
  exchangeCode,
  listAllUpcomingEvents,
  listUpcomingMeetEvents,
  refreshGoogleAccessToken,
  type ExchangedTokens,
} from "./calendar";
import {
  buildMicrosoftConsentUrl,
  exchangeMicrosoftCode,
  listAllUpcomingEventsMicrosoft,
  listUpcomingMeetEventsMicrosoft,
  microsoftAppAccessToken,
  microsoftOAuthConfigured,
  refreshMicrosoftAccessToken,
} from "./calendar-microsoft";
import {
  CalendarNeedsReconnectError,
  type CalendarEvent,
  type ListAllUpcomingEventsOptions,
  type ListUpcomingMeetEventsOptions,
  type ListUpcomingMeetEventsResult,
} from "./calendar-shared";
import {
  markCalendarNeedsReconnect,
  updateCalendarAccessToken,
  type CalendarConnection,
} from "./db";
import { domainOf } from "./tenancy";
import { CALENDAR_PROVIDERS, ORG_CALENDAR_SCOPE, type CalendarProvider, type OAuthCalendarProvider } from "./types";

/**
 * A row the org calendar provisioned (`lib/calendar-org.ts`): read with the
 * tenant's app-only token against the person's own mailbox, never refreshed.
 */
export function isOrgCalendar(conn: Pick<CalendarConnection, "grantedScopes">): boolean {
  return conn.grantedScopes?.includes(ORG_CALENDAR_SCOPE) ?? false;
}

/**
 * The one place Google and Microsoft are chosen between.
 *
 * `./calendar` and `./calendar-microsoft` are siblings that never import each
 * other; everything above them — the sync engine, the calendar routes — talks
 * to this module and to the neutral DTOs in `./calendar-shared`. Keeping the
 * dispatch in one file is what makes "which provider is this?" a question with
 * exactly one answer site rather than a `conn.provider` check sprinkled
 * through the callers.
 *
 * The `*For` reads take the whole `CalendarConnection` rather than a bare
 * access token, because the two facts a provider read needs beyond the token —
 * the org domain the external/internal rules key on, and (Microsoft only) the
 * connected account's own address — are both derived from the connection. The
 * callers used to derive `domainOf(conn.googleEmail)` themselves, three times.
 */

export type { ExchangedTokens } from "./calendar";

/** Is this provider's OAuth client configured on this deployment? */
export function providerConfigured(provider: OAuthCalendarProvider): boolean {
  switch (provider) {
    case "google":
      return calendarOAuthConfigured();
    case "microsoft":
      return microsoftOAuthConfigured();
  }
}

/**
 * Which providers this deployment can offer, as a complete record so a caller
 * can render one row per provider without knowing the set. An install that
 * only ever set `AUTH_GOOGLE_ID` reports `{ google: true, microsoft: false }`
 * and every calendar surface stays exactly as it was.
 */
export function configuredProviders(): Record<OAuthCalendarProvider, boolean> {
  return Object.fromEntries(
    CALENDAR_PROVIDERS.map((p) => [p, providerConfigured(p)])
  ) as Record<OAuthCalendarProvider, boolean>;
}

/**
 * The consent URL to send the user to. `includeDirectory` is the photo-import
 * extra: Google's People scopes, or Microsoft's `User.ReadBasic.All`.
 */
export function buildConsentUrlFor(
  provider: OAuthCalendarProvider,
  state: string,
  opts: { includeDirectory?: boolean; booking?: boolean } = {}
): string {
  switch (provider) {
    case "google":
      return buildConsentUrl(state, opts);
    case "microsoft":
      return buildMicrosoftConsentUrl(state, opts);
  }
}

/**
 * Trade an authorization code for tokens. Both providers answer in the same
 * shape; the vocabularies inside `grantedScopes` differ (Google returns full
 * scope URLs, Entra short names), which is what keeps every
 * `grantedScopes.includes(DIRECTORY_SCOPE)` gate failing safe on a Microsoft
 * row.
 */
export async function exchangeCodeFor(
  provider: OAuthCalendarProvider,
  code: string
): Promise<ExchangedTokens> {
  switch (provider) {
    case "google":
      return exchangeCode(code);
    case "microsoft":
      return exchangeMicrosoftCode(code);
  }
}

/**
 * Return a valid access token for a connection, refreshing + persisting if
 * stale.
 *
 * The freshness check and the persist are provider-neutral and unchanged from
 * when this lived in `./calendar`; only the refresh call dispatches. The one
 * substantive difference between the two providers is the refresh token:
 * **Entra rotates it** — the refresh response carries a new one and the token
 * we just sent is retired — while Google keeps issuing the same one and
 * returns nothing here. Persisting the rotated token is not housekeeping: drop
 * it and every Microsoft connection dies silently once the original token's
 * ~90-day inactivity window closes, with no error until the next refresh
 * fails.
 */
export async function getValidAccessToken(conn: CalendarConnection): Promise<string> {
  if (isOrgCalendar(conn)) return microsoftAppAccessToken();
  // A calendar link has no token to refresh: the stored secret IS the link.
  // One the provider stopped serving stays dead until a new link is pasted.
  if (conn.provider === "ics") {
    if (conn.needsReconnectAt) throw new CalendarNeedsReconnectError();
    return conn.refreshToken;
  }
  try {
    return await freshAccessToken(
      (refreshToken) => refreshFor(conn.provider === "microsoft" ? "microsoft" : "google", refreshToken),
      {
        accessToken: conn.accessToken,
        tokenExpiry: conn.tokenExpiry,
        refreshToken: conn.refreshToken,
        needsReconnect: Boolean(conn.needsReconnectAt),
      },
      {
        // Undefined on Google, and `updateCalendarAccessToken` reads that as
        // "leave the stored token alone" rather than clearing it.
        saveRefreshed: (t) => updateCalendarAccessToken(conn.userId, t.accessToken, t.tokenExpiry, t.refreshToken),
        markNeedsReconnect: async () => {
          await markCalendarNeedsReconnect(conn.userId);
          // Logged once per death: every later call short-circuits on `needsReconnectAt`.
          console.warn(
            `[calendar] provider refused the refresh token for user=${conn.userId} ` +
              `provider=${conn.provider ?? "google"}; marked needs_reconnect`
          );
        },
      }
    );
  } catch (err) {
    if (err instanceof OAuthNeedsReconnectError) throw new CalendarNeedsReconnectError();
    throw err;
  }
}

function refreshFor(
  provider: OAuthCalendarProvider,
  refreshToken: string
): Promise<{ accessToken: string; tokenExpiry: string; refreshToken?: string }> {
  switch (provider) {
    case "google":
      return refreshGoogleAccessToken(refreshToken);
    case "microsoft":
      return refreshMicrosoftAccessToken(refreshToken);
  }
}

/**
 * A calendar link the provider no longer serves (reset, unpublished, deleted)
 * is the link's version of a refused refresh token: marked once, then left
 * alone until the person pastes a fresh one, which clears the mark.
 */
async function readIcs<T>(conn: CalendarConnection, read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (err) {
    if (!(err instanceof IcsFetchError) || !err.revoked) throw err;
    await markCalendarNeedsReconnect(conn.userId);
    console.warn(`[calendar] calendar link no longer served for user=${conn.userId}; marked needs_reconnect`);
    throw new CalendarNeedsReconnectError();
  }
}

/**
 * The narrow sync read: events carrying a meeting link inside the requested
 * window, plus cancellations, for the connection's provider.
 */
export function listUpcomingMeetEventsFor(
  conn: CalendarConnection,
  accessToken: string,
  opts: ListUpcomingMeetEventsOptions = {}
): Promise<ListUpcomingMeetEventsResult> {
  const ownDomain = domainOf(conn.googleEmail);
  switch (conn.provider ?? "google") {
    case "google":
      return listUpcomingMeetEvents(accessToken, ownDomain, opts);
    case "microsoft":
      // Graph flags nobody as `self`, so the connected account's own address is
      // what identifies the user's organizer and attendee rows.
      return listUpcomingMeetEventsMicrosoft(
        accessToken,
        ownDomain,
        conn.googleEmail,
        opts,
        isOrgCalendar(conn) ? conn.googleEmail : undefined
      );
    case "ics":
      return readIcs(conn, listUpcomingMeetEventsIcs(accessToken, ownDomain, conn.googleEmail, opts));
  }
}

/** The wide display read: every event in [fromISO, toISO), link or not. */
export function listAllUpcomingEventsFor(
  conn: CalendarConnection,
  accessToken: string,
  opts: ListAllUpcomingEventsOptions
): Promise<CalendarEvent[]> {
  const ownDomain = domainOf(conn.googleEmail);
  switch (conn.provider ?? "google") {
    case "google":
      return listAllUpcomingEvents(accessToken, ownDomain, opts);
    case "microsoft":
      return listAllUpcomingEventsMicrosoft(
        accessToken,
        ownDomain,
        conn.googleEmail,
        opts,
        isOrgCalendar(conn) ? conn.googleEmail : undefined
      );
    case "ics":
      return readIcs(conn, listAllUpcomingEventsIcs(accessToken, ownDomain, conn.googleEmail, opts));
  }
}
