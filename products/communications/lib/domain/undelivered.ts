import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";

/** Runs in the transaction that gives the message up. */
export async function noteUndelivered(
  tx: Database,
  input: { conversationId: string; messageId: string | null; note: string; action: string; reason: string; waits?: boolean },
): Promise<void> {
  await tx.execute(sql`select 1 from conversations where id = ${input.conversationId} for update`);
  await tx.execute(sql`
    insert into messages (id, conversation_id, kind, body, author_name, request_id)
    values (${randomUUID()}, ${input.conversationId}, 'note', ${input.note}, 'Culpeo', ${randomUUID()}::uuid)`);
  await tx.execute(sql`
    update conversations set ${input.waits === false ? sql.empty() : sql`status = case when status = 'resolved' then 'open' else status end, waiting_since = coalesce(waiting_since, now()),`}
      version = version + 1, updated_at = now() where id = ${input.conversationId}`);
  await tx.execute(sql`
    insert into audit_events (id, conversation_id, action, details)
    values (${randomUUID()}, ${input.conversationId}, ${input.action}, ${JSON.stringify({ messageId: input.messageId, reason: input.reason })}::jsonb)`);
}
