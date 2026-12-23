import "server-only";
import { decideAccess } from "./access";
import { microsoftMailboxReadable, microsoftOrgCalendarConfigured } from "./calendar-microsoft";
import { isOrgCalendar } from "./calendar-provider";
import { stopPush } from "./calendar-push";
import {
  deleteCalendarConnection,
  getCalendarConnection,
  listUsersWithoutCalendar,
  upsertCalendarConnection,
  noteCalendarSettled,
} from "./db";
import { ORG_CALENDAR_OPTED_OUT, ORG_CALENDAR_SCOPE } from "./types";

/**
 * A tenant admin consents once to the application permission `Calendars.Read`, and each member gets a calendar
 * row read with the app-only token. A provisioned row starts at auto-join `"none"`: it never records by
 * itself. A mailbox that is missing (404) or outside the Exchange policy (403) gets no row. Disconnecting
 * leaves an opted-out marker, so the next sweep does not hand it back. A member who connected a calendar
 * themselves keeps it.
 */

export const orgCalendarEnabled = microsoftOrgCalendarConfigured;

/** Addresses whose probe said no, asked again hourly rather than on every tick. */
const NOT_READABLE_RETRY_MS = 60 * 60_000;
const notReadable = new Map<string, number>();

/** Only if their mailbox is readable. */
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
    // The person has no token: reads use the app-only one.
    refreshToken: "",
    accessToken: null,
    tokenExpiry: null,
    autoJoin: false,
    // Insert-only: a conflict keeps the rule the person already chose.
    autoJoinRule: "none",
    grantedScopes: [ORG_CALENDAR_SCOPE],
  });
  return true;
}

export async function ensureOrgCalendarConnections(): Promise<number> {
  if (!orgCalendarEnabled()) return 0;
  let provisioned = 0;
  for (const user of await listUsersWithoutCalendar()) {
    // A users row exists even for a person the console refused. Never read their mailbox.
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
 * An org row becomes an opted-out marker, which readers treat as no connection; one the person connected
 * themselves is deleted.
 */
export async function disconnectCalendar(userId: string): Promise<void> {
  const conn = await getCalendarConnection(userId);
  if (conn) await stopPush(conn);
  if (conn && isOrgCalendar(conn)) {
    await upsertCalendarConnection({ ...conn, grantedScopes: [ORG_CALENDAR_OPTED_OUT] });
    return;
  }
  await deleteCalendarConnection(userId);
  // Fennec may have this calendar too, and must not bring it back.
  await noteCalendarSettled(userId);
}
