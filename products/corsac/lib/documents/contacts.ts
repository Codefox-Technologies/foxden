import { and, desc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { contacts } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

export type ContactRow = typeof contacts.$inferSelect;

/**
 * Remember a person the sender just put on a document (spec: address book,
 * 0014). Idempotent on (owner, lower(email)): a repeat use bumps the counter
 * and refreshes the name, so the book stays ordered by who is actually used
 * and a corrected spelling wins. Never throws into the caller's path —
 * failing to remember a contact must not fail adding a recipient.
 */
export async function rememberContact(
  dbx: DbOrTx,
  ownerId: string | null,
  input: { name: string; email: string },
): Promise<void> {
  // Lower-cased on the way in: the book is a convenience index, and one
  // person typed two ways must not become two entries. Recipients keep the
  // address exactly as it was entered — that's the evidence, this isn't.
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  if (!ownerId || !email) return;
  await dbx
    .insert(contacts)
    .values({ id: newId("cnt"), ownerId, name, email })
    .onConflictDoUpdate({
      target: [contacts.ownerId, contacts.email],
      set: {
        name,
        useCount: sql`${contacts.useCount} + 1`,
        lastUsedAt: new Date(),
      },
    });
}

/** The owner's book, most-used first then most-recent. */
export async function listContacts(
  dbx: DbOrTx,
  ownerId: string,
  limit = 200,
): Promise<ContactRow[]> {
  return dbx
    .select()
    .from(contacts)
    .where(eq(contacts.ownerId, ownerId))
    .orderBy(desc(contacts.useCount), desc(contacts.lastUsedAt))
    .limit(limit);
}

/** Drop one contact from the book. Recipients already sent are untouched. */
export async function forgetContact(
  dbx: DbOrTx,
  ownerId: string,
  contactId: string,
): Promise<void> {
  await dbx
    .delete(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.ownerId, ownerId)));
}
