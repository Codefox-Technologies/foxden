import { and, desc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { contacts } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

type ContactRow = typeof contacts.$inferSelect;

/**
 * Idempotent on (owner, lower(email)): a repeat bumps the counter and refreshes the name. Never throws:
 * failing to remember a contact must not fail adding a recipient.
 */
export async function rememberContact(
  dbx: DbOrTx,
  ownerId: string | null,
  input: { name: string; email: string },
): Promise<void> {
  // Lower-cased, so one person typed two ways is one entry. Recipients keep the address exactly as entered: that
  // is the evidence, this is not.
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

/** Recipients already on documents are untouched. */
export async function forgetContact(
  dbx: DbOrTx,
  ownerId: string,
  contactId: string,
): Promise<void> {
  await dbx
    .delete(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.ownerId, ownerId)));
}
