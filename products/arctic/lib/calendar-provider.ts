import "server-only";
import { OAuthNeedsReconnectError, freshAccessToken } from "@codefox/shared/integrations/oauth";
import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { grantedFeatures } from "@codefox/shared/integrations/scopes";
import { IcsFetchError, listAllUpcomingEventsIcs, listUpcomingMeetEventsIcs } from "./calendar-ics";
import {
  buildConsentUrl,
  calendarOAuthConfigured,
  exchangeCode,
  findMeetEvent,
  googleClientId,
  listAllUpcomingEvents,
  listUpcomingMeetEvents,
  refreshGoogleAccessToken,
  type ExchangedTokens,
} from "./calendar";
import {
  buildMicrosoftConsentUrl,
  exchangeMicrosoftCode,
  findMeetEventMicrosoft,
  listAllUpcomingEventsMicrosoft,
  listUpcomingMeetEventsMicrosoft,
  microsoftAppAccessToken,
  microsoftClientId,
  microsoftOAuthConfigured,
  refreshMicrosoftAccessToken,
} from "./calendar-microsoft";
import {
  CalendarNeedsReconnectError,
  type CalendarEvent,
  type ListAllUpcomingEventsOptions,
  type ListUpcomingMeetEventsOptions,
  type ListUpcomingMeetEventsResult,
  type UpcomingEvent,
} from "./calendar-shared";
import {
  markCalendarNeedsReconnect,
  updateCalendarAccessToken,
  type CalendarConnection,
} from "./db";
import { publish } from "./live";
import { notifyCalendarStopped } from "./notifications";
import { domainOf } from "./tenancy";
import { CALENDAR_PROVIDERS, ORG_CALENDAR_SCOPE, type OAuthCalendarProvider } from "./types";

/** Read with the tenant's app-only token, never refreshed. */
export function isOrgCalendar(conn: Pick<CalendarConnection, "grantedScopes">): boolean {
  return conn.grantedScopes?.includes(ORG_CALENDAR_SCOPE) ?? false;
}

/**
 * The one place that chooses between Google and Microsoft: the two modules never import each other. The `*For`
 * reads take the whole connection, because the org domain and (on Microsoft) the account's own address come
 * from it.
 */

export type { ExchangedTokens } from "./calendar";

export function providerConfigured(provider: OAuthCalendarProvider): boolean {
  switch (provider) {
    case "google":
      return calendarOAuthConfigured();
    case "microsoft":
      return microsoftOAuthConfigured();
  }
}

/** A complete record, so a caller can draw one row per provider. */
export function configuredProviders(): Record<OAuthCalendarProvider, boolean> {
  return Object.fromEntries(
    CALENDAR_PROVIDERS.map((p) => [p, providerConfigured(p)])
  ) as Record<OAuthCalendarProvider, boolean>;
}

/** The app at each provider that people here connect with; null where there is none. */
export const providerClientIds = () => ({ google: googleClientId(), microsoft: microsoftClientId() });

export function buildConsentUrlFor(
  provider: OAuthCalendarProvider,
  state: string,
  opts: { booking?: boolean } = {}
): string {
  switch (provider) {
    case "google":
      return buildConsentUrl(state, opts);
    case "microsoft":
      return buildMicrosoftConsentUrl(state, opts);
  }
}

/** `grantedScopes` differs: Google returns full scope URLs, Entra short names. */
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
 * Refreshes and stores the token when stale. Entra rotates the refresh token, so the new one must be stored:
 * without it every Microsoft connection dies once the old token's ~90 days run out. Google keeps the same one
 * and returns none.
 */
export async function getValidAccessToken(conn: CalendarConnection): Promise<string> {
  if (isOrgCalendar(conn)) return microsoftAppAccessToken();
  // A calendar link has no token: the stored secret is the link. One the provider stopped serving stays dead
  // until a new link is pasted.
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
        // Undefined on Google, which `updateCalendarAccessToken` reads as "leave the stored token alone".
        saveRefreshed: (t) => updateCalendarAccessToken(conn.userId, t.accessToken, t.tokenExpiry, t.refreshToken),
        markNeedsReconnect: () => connectionStopped(conn, "the refresh token was refused"),
      }
    );
  } catch (err) {
    if (err instanceof OAuthNeedsReconnectError) throw new CalendarNeedsReconnectError();
    throw err;
  }
}

/** Marks the connection dead until its person acts, and tells them the first time only. */
async function connectionStopped(conn: CalendarConnection, why: string): Promise<void> {
  if (!(await markCalendarNeedsReconnect(conn.userId))) return;
  console.warn(`[calendar] user=${conn.userId} provider=${conn.provider ?? "google"} needs to reconnect: ${why}`);
  await notifyCalendarStopped(conn.userId);
  publish(conn.orgId, { topic: "calendar" });
}

/** At Google a person can leave the calendar box unticked. */
function calendarNotGranted(conn: CalendarConnection, err: ProviderApiError): boolean {
  if (err.kind !== "forbidden") return false;
  if (err.provider === "microsoft") return err.reason === "ErrorAccessDenied";
  // An API switched off in the project is a 403 too, and no person can fix that one.
  const has = grantedFeatures("google", conn.grantedScopes ?? []);
  return err.reason === "insufficientPermissions" && !has.includes("calendar") && !has.includes("calendarBooking");
}

/**
 * A token revoked before its hour is up is refused by the read, not by a refresh, so one new token is asked
 * for; what is still refused then is the person's to fix.
 */
export async function withAccessToken<T>(conn: CalendarConnection, call: (accessToken: string) => Promise<T>): Promise<T> {
  const theirs = conn.provider !== "ics" && !isOrgCalendar(conn);
  try {
    return await call(await getValidAccessToken(conn));
  } catch (err) {
    if (!theirs || !(err instanceof ProviderApiError)) throw err;
    if (err.kind === "auth_revoked") {
      try {
        return await call(await getValidAccessToken({ ...conn, accessToken: null }));
      } catch (again) {
        if (!(again instanceof ProviderApiError) || again.kind !== "auth_revoked") throw again;
        await connectionStopped(conn, "a new access token was refused");
        throw new CalendarNeedsReconnectError();
      }
    }
    if (!calendarNotGranted(conn, err)) throw err;
    await connectionStopped(conn, "the calendar permission was not granted");
    throw new CalendarNeedsReconnectError();
  }
}

export function refreshFor(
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
 * A link no longer served is marked once, then left alone until the person pastes a new one, which clears the
 * mark.
 */
async function readIcs<T>(conn: CalendarConnection, read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (err) {
    if (!(err instanceof IcsFetchError) || !err.revoked) throw err;
    await connectionStopped(conn, "the calendar link is no longer served");
    throw new CalendarNeedsReconnectError();
  }
}

/** Events with a meeting link inside the window, plus cancellations. */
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
      // Graph flags nobody as `self`, so the account's own address identifies the user's rows.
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

/** Null when the event is gone or is no call: tells a meeting moved past the window from a deleted one. */
export async function findMeetEventFor(
  conn: CalendarConnection,
  accessToken: string,
  eventId: string,
  signal?: AbortSignal
): Promise<UpcomingEvent | null> {
  const ownDomain = domainOf(conn.googleEmail);
  try {
    switch (conn.provider ?? "google") {
      case "google":
        return await findMeetEvent(accessToken, ownDomain, eventId, signal);
      case "microsoft":
        return await findMeetEventMicrosoft(
          accessToken,
          ownDomain,
          conn.googleEmail,
          eventId,
          isOrgCalendar(conn) ? conn.googleEmail : undefined,
          signal
        );
      case "ics": {
        const far = await readIcs(conn, listUpcomingMeetEventsIcs(accessToken, ownDomain, conn.googleEmail, { lookaheadDays: 366 }));
        return far.events.find((e) => e.id === eventId || e.formerId === eventId) ?? null;
      }
    }
  } catch (err) {
    // `invalid`: an id from the calendar connected before this one.
    if (err instanceof ProviderApiError && (err.kind === "not_found" || err.kind === "invalid")) return null;
    throw err;
  }
}

/** [fromISO, toISO), with or without a meeting link. */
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
