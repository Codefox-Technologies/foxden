import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { contacts, enrolments, enrolmentSteps, outreachMessages, type EnrolmentRow } from "@/lib/db/schema";
import { stopFor } from "./engine/stop";
import { ENGINE_WORDS } from "./words";

/**
 * In the erase's transaction, before the contact row goes. Their enrolments stop first: a due step with no contact
 * would hold its mailbox's turn for good. Then every address, frozen word and message text of theirs is cleared,
 * found by the contact AND by every address they held, so mail from an alias that matched no enrolment goes too. The
 * counts stay.
 */
export async function forgetOutreach(tx: Tx, contact: { id: string; normalizedEmail: string }): Promise<number> {
  const address = contact.normalizedEmail.trim().toLowerCase();
  const system = { userId: null, via: "system" as const };
  await stopFor(tx, { contactId: contact.id }, "removed", system);
  await stopFor(tx, { address }, "removed", system);
  const theirs = await tx
    .select({ id: enrolments.id, frozen: enrolments.frozen, address: enrolments.address })
    .from(enrolments)
    .where(or(eq(enrolments.contactId, contact.id), eq(enrolments.address, address)));
  const ids = theirs.map((e) => e.id);
  const [person] = await tx.select({ firstName: contacts.firstName, email: contacts.email }).from(contacts).where(eq(contacts.id, contact.id));
  // The contact's, and each one an enrolment of theirs was sent to (an alias Fennec held).
  const held = [...new Set([address, person?.email, ...theirs.map((e) => e.address)].filter((a): a is string => !!a).map((a) => a.trim().toLowerCase()))];
  await forgetEnrolments(tx, theirs, [person?.firstName, person?.email, address]);
  // Bare or as "Name <address>".
  const bare = (col: typeof outreachMessages.fromAddress | typeof outreachMessages.toAddress) => sql`lower(trim(coalesce(substring(${col} from '<([^>]+)>'), ${col})))`;
  const heldList = sql.join(held.map((a) => sql`${a}`), sql`, `);
  await tx
    .update(outreachMessages)
    .set({ text: null, subject: null, fromAddress: null, toAddress: null, draft: null })
    .where(
      or(
        eq(outreachMessages.contactId, contact.id),
        ids.length ? inArray(outreachMessages.enrolmentId, ids) : sql`false`,
        sql`${bare(outreachMessages.fromAddress)} IN (${heldList})`,
        sql`${bare(outreachMessages.toAddress)} IN (${heldList})`,
      ),
    );
  return ids.length;
}

/** Whether a contact held them or only an address (Compliance's area erase). */
export async function forgetEnrolments(tx: Tx, theirs: ReadonlyArray<{ id: string; frozen: EnrolmentRow["frozen"] }>, names: ReadonlyArray<string | null | undefined>): Promise<void> {
  const ids = theirs.map((e) => e.id);
  if (!ids.length) return;
  // Withdrawn: nothing of theirs is ever sent again, and a settle left looking for a person who is gone would hold its
  // mailbox's turn.
  await tx.update(enrolmentSteps).set({ state: "withdrawn", claimedUntil: null }).where(and(inArray(enrolmentSteps.enrolmentId, ids), inArray(enrolmentSteps.state, ["claimed", "in_doubt"])));
  for (const e of theirs) {
    // No one's: which version of each step they got, and the rule's answer.
    const kept = { ...(e.frozen.variants ? { variants: e.frozen.variants } : {}), ...(e.frozen.decision ? { decision: e.frozen.decision } : {}) };
    // The stop's free text is a hand-over's admission sentence, which names them; a member's note on an ask or a
    // send-back is written about them.
    await tx.update(enrolments).set({ address: null, frozen: kept, thread: null, stopWords: null, askNote: null, sentBackNote: null }).where(eq(enrolments.id, e.id));
  }
  await tx.update(enrolmentSteps).set({ text: null }).where(and(inArray(enrolmentSteps.enrolmentId, ids), isNotNull(enrolmentSteps.text)));
  // A note that waits for their line names them by first name or address.
  const notes = names.filter((n): n is string => !!n).map((n) => ENGINE_WORDS.lineMissing(n));
  if (notes.length) await tx.update(enrolmentSteps).set({ skipReason: null }).where(and(inArray(enrolmentSteps.enrolmentId, ids), inArray(enrolmentSteps.skipReason, notes)));
}
