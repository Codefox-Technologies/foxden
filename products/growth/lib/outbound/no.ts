import { eq } from "drizzle-orm";
import { suppressAddresses } from "@/lib/audience/suppressions";
import type { DbOrTx } from "@/lib/db/client";
import { contacts, enrolments } from "@/lib/db/schema";
import { nudgeFennec } from "@/lib/fennec/report";
import { stopFor, type StopBy } from "./engine/stop";

/**
 * A person's no to a sales email is a no to all email, whichever way they said it. Every enrolment of theirs stops,
 * and their addresses (the contact's, the one written to, the one they answered from) go on the do-not-mail list, so
 * Fennec is told. An address on the list already keeps its reason.
 */
export interface NoFrom {
  contactId: string | null;
  enrolmentId?: string | null;
  /** The address they answered from. */
  from?: string | null;
}

export async function noToAllEmail(tx: DbOrTx, who: NoFrom, by: StopBy, opts: { at: Date; note?: string }): Promise<{ stopped: number }> {
  const [contact] = who.contactId ? await tx.select({ email: contacts.normalizedEmail }).from(contacts).where(eq(contacts.id, who.contactId)) : [];
  const [enrolment] = who.enrolmentId ? await tx.select({ email: enrolments.address }).from(enrolments).where(eq(enrolments.id, who.enrolmentId)) : [];
  const addresses = [...new Set([contact?.email, enrolment?.email, who.from].flatMap((a) => (a ? [a.trim().toLowerCase()] : [])))];
  const target = who.contactId ? { contactId: who.contactId } : addresses[0] ? { address: addresses[0] } : null;
  if (!target) return { stopped: 0 };
  const { stopped } = await stopFor(tx, target, "opted_out", by, { at: opts.at });
  await suppressAddresses(tx, addresses.map((normalizedEmail) => ({ normalizedEmail, reason: "unsubscribed", source: "outreach", note: opts.note ?? null, by: by.userId })));
  await nudgeFennec(tx, "outreach-no");
  return { stopped: stopped.length };
}
