import { and, eq, isNull } from "drizzle-orm";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { callSubject, dayIn, type TodayAsk, type TodayEntry } from "@codefox/shared/contracts/today.ts";
import { decideAccess } from "@/lib/access/feed";
import { listCallbacks } from "@/lib/callbacks/query";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { callerNameFrom } from "@/lib/fennec/contact-view";
import { listWorklist, soleTenantId } from "./query";

/**
 * What nobody has taken is the team's, not one person's, and stays out. A missed call is due the day it came in, so
 * one kept from an earlier day reads as overdue.
 */
export async function followUpsToday({ user, day }: TodayAsk): Promise<{ items: TodayEntry[] }> {
  const [person] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, user), isNull(users.deactivatedAt))).limit(1);
  const tenantId = await soleTenantId();
  if (!person || !tenantId || !logAccessDecision(person.id, await decideAccess(person.id))) return { items: [] };
  const [{ items }, { callbacks }] = await Promise.all([listWorklist(tenantId), listCallbacks(tenantId, { userId: person.id, scope: "mine" })]);
  const taken = items.filter(item => item.claimedBy?.userId === person.id).map((item): TodayEntry => {
    const name = callerNameFrom(item.contact, item.savedContact);
    return {
      id: item.id, kind: item.kind === "voicemail" ? "voicemail" : "missed_call",
      title: `${item.kind === "voicemail" ? "Voicemail" : "Missed call"} from ${name ?? item.callerDisplay ?? "an unknown caller"}`,
      detail: name && item.callerDisplay ? item.callerDisplay : item.numberLabel,
      at: null, due: dayIn(day.zone, new Date(item.createdAt)).date,
      href: `/worklist?tab=${item.kind}&show=mine`, of: callSubject(item.interactionId),
    };
  });
  const booked = callbacks.filter(cb => (cb.mine || cb.takenBy?.userId === person.id) && Date.parse(cb.dueAt) < day.end.getTime()).map((cb): TodayEntry => ({
    id: cb.id, kind: "callback", title: `Call ${cb.savedContact?.name ?? cb.callerNumber} back`,
    detail: cb.note || (cb.savedContact ? cb.callerNumber : cb.clientLabel), at: null, due: cb.dueAt, href: "/worklist?tab=callbacks",
  }));
  return { items: [...taken, ...booked] };
}
