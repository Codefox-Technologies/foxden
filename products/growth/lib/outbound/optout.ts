import { and, eq, isNull } from "drizzle-orm";
import { suppressAddresses } from "@/lib/audience/suppressions";
import { writeAudit } from "@/lib/audit/write";
import type { Db } from "@/lib/db/client";
import { contacts, suppressions } from "@/lib/db/schema";
import { nudgeFennec } from "@/lib/fennec/report";
import { stopFor } from "./engine/stop";
import { readStopToken } from "./tokens";

/**
 * Opening the page changes nothing (a mail scanner opens links too); the button, or a mail app's one-click POST,
 * stops every enrolment at once and puts the address on the do-not-mail list. Fennec's unsubscribe is written after
 * this commits. Never held, and no setting turns it off.
 */

export interface StopView {
  /** Null when the company no longer holds the person. */
  email: string | null;
  stopped: boolean;
}

/** Null when it is not one this server signed. */
export async function readStop(db: Db, token: string): Promise<StopView | null> {
  const named = readStopToken(token);
  if (!named) return null;
  const [contact] = await db.select({ email: contacts.normalizedEmail }).from(contacts).where(eq(contacts.id, named.contactId)).limit(1);
  if (!contact) return { email: null, stopped: true };
  const [listed] = await db.select({ email: suppressions.normalizedEmail }).from(suppressions).where(and(eq(suppressions.normalizedEmail, contact.email), isNull(suppressions.removedAt))).limit(1);
  return { email: contact.email, stopped: Boolean(listed) };
}

/** `invalid` for a token this server did not sign; `done` however often it comes. */
export async function optOutByToken(db: Db, token: string, how: "page" | "one_click", now: Date = new Date()): Promise<"done" | "invalid"> {
  const named = readStopToken(token);
  if (!named) return "invalid";
  return db.transaction(async (tx) => {
    const [contact] = await tx.select({ id: contacts.id, email: contacts.normalizedEmail }).from(contacts).where(eq(contacts.id, named.contactId)).limit(1);
    if (!contact) return "done" as const;
    const stopped = await stopFor(tx, { contactId: contact.id }, "opted_out", { userId: null, via: "system" }, { at: now });
    const listed = await suppressAddresses(tx, [{ normalizedEmail: contact.email, reason: "unsubscribed", source: "outreach" }]);
    if (stopped.stopped.length || listed.length) {
      await writeAudit(tx, { actor: { type: "system" }, action: "outreach.opted_out", targetType: "contact", targetId: contact.id, meta: { how, stopped: stopped.stopped.length } });
      await nudgeFennec(tx, "outreach-stop");
    }
    return "done" as const;
  });
}
