import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { whatsAppWindow } from "./window";

// The hook that puts an answer on its way to a customer's phone.
//
// Called inside the transaction that added the message, so a reply that rolls back sends nothing — the same
// transactional-outbox arrangement as `lib/slack/record.ts`. It costs one read when the conversation is not a
// WhatsApp one, and never talks to Meta: the outbox does that, later, from the row written here.

type Row = {
  conversation_id: string;
  recipient: string;
  connection_id: string;
  window_opened_at: Date | string | null;
};

/**
 * Queue an outbound WhatsApp message for a reply just added to a conversation.
 *
 * Only for a message a customer should see: a staff reply or an agent reply, never an internal note. A note is the
 * team talking to itself, and sending it to the customer's phone is the one mistake here that cannot be taken back.
 *
 * Nothing is queued when Meta would refuse it. Outside the 24-hour customer-service window there is no template to
 * fall back on, so a queued row would fail hours later with nobody watching; refusing to queue it means the inbox
 * can say so while the staff member is still there (`whatsAppWindowWords`).
 */
export async function recordWhatsApp(
  tx: Database,
  conversationId: string,
  input: { messageId: string; kind: "outgoing" | "note" },
): Promise<void> {
  if (input.kind === "note") return;

  const rows = await tx.execute(sql`
    select c.id as conversation_id, ci.external_id as recipient, k.id as connection_id,
      c.whatsapp_window_opened_at as window_opened_at
    from conversations c
    join channel_identities ci on ci.contact_id = c.contact_id and ci.inbox_id = c.inbox_id and ci.channel = 'whatsapp'
    join whatsapp_connections k on k.state = 'active' and k.inbox_id = c.inbox_id
    where c.id = ${conversationId}
    limit 1`);
  const row = rows[0] as Row | undefined;
  if (!row) return;

  // Decided here rather than in the outbox so the refusal is visible to the person who just typed, not discovered
  // by a worker. The outbox checks again when it sends, because the window can close while a message waits.
  if (!whatsAppWindow(row.window_opened_at).open) return;

  await tx.execute(sql`
    insert into whatsapp_deliveries (id, connection_id, conversation_id, message_id, kind, recipient, dedupe_key)
    values (${randomUUID()}, ${row.connection_id}, ${conversationId}, ${input.messageId}::uuid, 'text', ${row.recipient},
      ${`text:${input.messageId}`})
    on conflict (dedupe_key) do nothing`);
}
