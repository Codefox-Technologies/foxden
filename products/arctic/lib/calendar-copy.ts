import "server-only";
import { openCalendarKey, type calendarCopyRequestSchema } from "@codefox/shared/contracts/arctic-fennec.ts";
import { googleScopesFor, grantedFeatures, microsoftScopesFor } from "@codefox/shared/integrations/scopes";
import { grantIsDead } from "@codefox/shared/integrations/oauth";
import { decideAccess } from "./access";
import { refreshFor } from "./calendar-provider";
import { getDb, noteCalendarSettled, setCalendarAutoShareRule, upsertCalendarConnection } from "./db";
import { fennecPeoplePeer } from "./fennec-people";
import { notifyCalendarCopied } from "./notifications";
import { kickCalendar } from "./sync";

/**
 * A calendar somebody connected in Fennec, followed here too without asking them to connect it again. They were not
 * asked anything, so nobody else may learn anything from it: nothing is recorded and nothing is shared, whatever the
 * company's default, until they choose otherwise. They are told once.
 */

/**
 * Of these people, whose calendar Fennec may hand over: active, with none here, and who never had one. Somebody with
 * a meeting made from a calendar had one before disconnects were noted, and ended it.
 */
export async function calendarsWanted(emails: string[]): Promise<Set<string>> {
  const db = getDb();
  if (!db || emails.length === 0) return new Set();
  const rows = await db<{ email: string }[]>`
    select lower(u.email) as email from users u
     where lower(u.email) = any(${emails}::text[]) and u.deactivated_at is null
       and not exists (select 1 from calendar_connections c where c.user_id = u.id)
       and not exists (select 1 from calendar_copies k where k.user_id = u.id)
       and not exists (select 1 from meetings m where m.created_by = u.id and m.calendar_event_id is not null)`;
  return new Set(rows.map((r) => r.email));
}

export async function copyCalendar(ask: (typeof calendarCopyRequestSchema)["_output"]): Promise<{ copied: boolean }> {
  const no = { copied: false };
  const db = getDb();
  const secret = fennecPeoplePeer()?.secret;
  const refreshToken = secret ? openCalendarKey(secret, ask.email, ask.sealed) : null;
  if (!db || !refreshToken || !(await calendarsWanted([ask.email])).has(ask.email)) return no;
  // What Arctic uses of the grant. Fennec's also reads mail, which nothing here may take for its own.
  const used: string[] = ask.provider === "google" ? googleScopesFor(["calendar", "calendarBooking"]) : microsoftScopesFor(["calendar", "calendarBooking"]);
  const scopes = ask.scopes.filter((s) => used.some((u) => u.toLowerCase() === s.toLowerCase()));
  const features: string[] = ask.provider === "google" ? grantedFeatures("google", scopes) : grantedFeatures("microsoft", scopes);
  if (!features.includes("calendar") && !features.includes("calendarBooking")) return no;

  const [user] = await db<{ id: string; org_id: string }[]>`select id, org_id from users where lower(email) = ${ask.email} and deactivated_at is null`;
  // A person Admin refused still has a row here.
  if (!user || !(await decideAccess(user.id)).allow) return no;
  let fresh: Awaited<ReturnType<typeof refreshFor>>;
  try {
    fresh = await refreshFor(ask.provider, refreshToken);
  } catch (err) {
    // Refused for good: not asked for again. Anything else is tried at Fennec's next round.
    if (grantIsDead(err)) await noteCalendarSettled(user.id);
    return no;
  }
  if (!(await noteCalendarSettled(user.id))) return no;
  // They may have connected one themselves while the provider answered.
  const [theirs] = await db`select 1 from calendar_connections where user_id = ${user.id}`;
  if (theirs) return no;
  await upsertCalendarConnection({
    userId: user.id,
    orgId: user.org_id,
    provider: ask.provider,
    googleEmail: ask.account,
    refreshToken: fresh.refreshToken ?? refreshToken,
    accessToken: fresh.accessToken,
    tokenExpiry: fresh.tokenExpiry,
    autoJoin: false,
    autoJoinRule: "none",
    grantedScopes: scopes,
  });
  await setCalendarAutoShareRule(user.id, "none");
  await notifyCalendarCopied(user.id);
  kickCalendar(user.id);
  return { copied: true };
}
