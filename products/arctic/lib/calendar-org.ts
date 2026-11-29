import "server-only";
import { decideAccess } from "./access";
import { microsoftMailboxReadable, microsoftOrgCalendarConfigured } from "./calendar-microsoft";
import { isOrgCalendar } from "./calendar-provider";
import {
  deleteCalendarConnection,
  getCalendarConnection,
  listUsersWithoutCalendar,
  upsertCalendarConnection,
} from "./db";
import { ORG_CALENDAR_OPTED_OUT, ORG_CALENDAR_SCOPE } from "./types";

/**
 * The org calendar: every member's Microsoft 365 calendar, with nobody
 * clicking "Connect".
 *
 * The per-person connect asks each member to find Settings, pick a provider
 * and pass a consent screen. On Acme's install 37 people had access and none
 * connected. Here a tenant admin consents ONCE to the APPLICATION permission
 * `Calendars.Read` (`AUTH_MICROSOFT_ORG_CALENDAR=on` plus a real
 * `AUTH_MICROSOFT_TENANT`), and the cron sweep gives each signed-in member a
 * calendar row reading their own mailbox with the app-only token.
 *
 * Three rules keep that from being a surprise:
 *
 *  - **It never records on its own.** A provisioned row starts at auto-join
 *    `"none"`: meetings appear on the member's calendar, one click records one,
 *    and "record automatically" is still the member's own choice in Settings.
 *  - **It only reads mailboxes the tenant lets it read.** Each address is
 *    probed first; no mailbox (404) or outside the Exchange
 *    ApplicationAccessPolicy (403) means no row.
 *  - **A member can turn it off, and it stays off.** Disconnecting an org row
 *    leaves an opted-out marker instead of deleting it, so the next sweep does
 *    not hand it back; Connect clears the marker.
 *
 * A member who already connected a calendar themselves keeps that connection:
 * the sweep only looks at people with no row at all.
 */

export const orgCalendarEnabled = microsoftOrgCalendarConfigured;

/**
 * Addresses whose probe said no, and when. The sweep runs every minute; a
 * guest or an out-of-policy mailbox is re-asked hourly rather than on every
 * tick.
 */
const NOT_READABLE_RETRY_MS = 60 * 60_000;
const notReadable = new Map<string, number>();

/** Give one person an org calendar row, if their mailbox is readable. */
export async function provisionOrgCalendar(user: {
  id: string;
  orgId: string;
  email: string;
}): Promise<boolean> {
  if (!(await microsoftMailboxReadable(user.email))) return false;
  await upsertCalendarConnection({
    userId: user.id,
    orgId: user.orgId,
    provider: "microsoft",
    googleEmail: user.email,
    // No token of the person's own exists: reads use the app-only token.
    refreshToken: "",
    accessToken: null,
    tokenExpiry: null,
    autoJoin: false,
    // Insert-only (a conflict keeps the stored rule), so turning the org
    // calendar back on never resets a rule the person already chose.
    autoJoinRule: "none",
    grantedScopes: [ORG_CALENDAR_SCOPE],
  });
  return true;
}

/** Provision every active member who has no calendar row yet. Returns how many. */
export async function ensureOrgCalendarConnections(): Promise<number> {
  if (!orgCalendarEnabled()) return 0;
  let provisioned = 0;
  for (const user of await listUsersWithoutCalendar()) {
    // A users row is written before the sign-in's access decision, so a
    // person the console refused still has one. Never read their mailbox.
    if (!(await decideAccess(user.id)).allow) continue;
    const key = user.email.toLowerCase();
    const refusedAt = notReadable.get(key);
    if (refusedAt && Date.now() - refusedAt < NOT_READABLE_RETRY_MS) continue;
    if (await provisionOrgCalendar(user)) {
      notReadable.delete(key);
      provisioned++;
    } else {
      notReadable.set(key, Date.now());
    }
  }
  return provisioned;
}

/**
 * The one disconnect, for the route and the MCP tool. An org row becomes an
 * opted-out marker (readers treat it as no connection, the sweep leaves it
 * alone); anything the person connected themselves is deleted as before.
 */
export async function disconnectCalendar(userId: string): Promise<void> {
  const conn = await getCalendarConnection(userId);
  if (conn && isOrgCalendar(conn)) {
    await upsertCalendarConnection({ ...conn, grantedScopes: [ORG_CALENDAR_OPTED_OUT] });
    return;
  }
  await deleteCalendarConnection(userId);
}
