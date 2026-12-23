import "server-only";
import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { googleEventChanges } from "@codefox/shared/integrations/google-api";
import { graphCalendarChanges } from "@codefox/shared/integrations/graph-api";
import { isOrgCalendar } from "./calendar-provider";
import type { CalendarConnection } from "./db";

/**
 * Asks with the last answer's token (Google's sync token, Graph's delta link), one small request; the calendar
 * is read whole only on a yes.
 */

const DAY = 86_400_000;

export interface CalendarChanges {
  changed: boolean;
  /** null where the calendar has none (an iCal link), so it is read every time. */
  token: string | null;
}

export function graphOwner(conn: Pick<CalendarConnection, "googleEmail" | "grantedScopes">): string {
  return isOrgCalendar(conn) ? `users/${encodeURIComponent(conn.googleEmail)}` : "me";
}

/** With no token it only fetches one, and the answer is yes. */
export async function calendarChanges(
  conn: CalendarConnection,
  accessToken: string,
  token: string | null,
  signal?: AbortSignal,
): Promise<CalendarChanges> {
  if (conn.provider === "ics") return { changed: true, token: null };
  try {
    if (conn.provider === "microsoft") {
      const now = Date.now();
      const from = token ? { link: token } : { start: new Date(now - DAY).toISOString(), end: new Date(now + DAY).toISOString() };
      const { count, link } = await graphCalendarChanges(accessToken, graphOwner(conn), from, { signal });
      return { changed: !token || !link || count > 0, token: link };
    }
    const from = token ? { syncToken: token } : { since: new Date(Date.now() - 90 * DAY).toISOString() };
    const answer = await googleEventChanges(accessToken, "primary", from, { signal });
    return { changed: !token || !answer.token || answer.count > 0, token: answer.token };
  } catch (err) {
    if (!(err instanceof ProviderApiError) || (err.kind !== "not_found" && err.kind !== "invalid")) throw err;
    // The token ran out: start again.
    return token ? calendarChanges(conn, accessToken, null, signal) : { changed: true, token: null };
  }
}
