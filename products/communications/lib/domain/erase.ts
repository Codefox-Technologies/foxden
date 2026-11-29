import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { deleteObject } from "@/lib/storage";
import { notFound, requireLiveActor } from "./access";

/**
 * Erase a visitor: the contact behind one conversation, every conversation they had in any inbox, every message,
 * image, tag, note, draft and notification in those, and their contact details and sessions. A visitor's right to
 * have their data deleted (GDPR art. 17) needs a way to honour it that is not a database session.
 *
 * Someone who can manage Culpeo only, because it reaches inboxes a member may not see and cannot be undone. What
 * stays is one `visitor_erased` audit row naming who did it and how many conversations went, with no visitor data in
 * it. The AI usage counts of the erased runs go with them (they are keyed by run). Copies already outside Culpeo,
 * an email sent, a Slack thread, a Fennec lead, are not reached; the docs say so.
 */
export async function eraseVisitor(db: Database, actor: StaffUser, conversationId: string): Promise<{ conversations: number }> {
  const live = await requireLiveActor(db, actor);
  if (live.role !== "admin") throw new AppError("auth.forbidden", 403, "Only someone who can manage Culpeo can delete a visitor's data.");
  const { keys, conversations } = await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [found] = await tx.execute(sql`select contact_id from conversations where id = ${conversationId}::uuid for update`);
    if (!found) throw notFound();
    const contactId = String(found.contact_id);
    const ids = (await tx.execute(sql`select id from conversations where contact_id = ${contactId}::uuid for update`)).map((row) => String(row.id));
    const theirs = sql`(select id from conversations where contact_id = ${contactId}::uuid)`;
    const keys = (await tx.execute(sql`
      select a.storage_key from message_attachments a join messages m on m.id = a.message_id
      where m.conversation_id in ${theirs}`)).map((row) => String(row.storage_key));
    // Messages first: they point at AI runs, and runs (with their usage rows) at the conversation, without a cascade.
    await tx.execute(sql`delete from messages where conversation_id in ${theirs}`);
    await tx.execute(sql`delete from ai_usage where run_id in (select id from ai_runs where conversation_id in ${theirs})`);
    await tx.execute(sql`delete from ai_runs where conversation_id in ${theirs}`);
    await tx.execute(sql`delete from conversations where contact_id = ${contactId}::uuid`);
    await tx.execute(sql`delete from contacts where id = ${contactId}::uuid`);
    await tx.execute(sql`
      insert into audit_events (id, actor_user_id, action, details)
      values (${randomUUID()}, ${live.id}, 'visitor_erased', ${JSON.stringify({ conversations: ids.length })}::jsonb)`);
    return { keys, conversations: ids.length };
  });
  // After the commit, so a rollback never leaves rows pointing at deleted files; a file that fails to go is logged.
  for (const key of keys) {
    await deleteObject(key).catch((error) => console.warn(`[erase] attachment ${key} not deleted:`, error instanceof Error ? error.message : String(error)));
  }
  return { conversations };
}
