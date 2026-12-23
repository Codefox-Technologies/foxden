import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { noteUndelivered } from "@/lib/domain/undelivered";
import { AppError } from "@/lib/errors";
import { whatsAppWindow } from "./window";

// Called inside the transaction that added the message, so a reply that rolls back sends nothing.

type Route = {
  recipient: string;
  /** Null while no number is connected with a token Meta takes. */
  connection_id: string | null;
  window_opened_at: Date | string | null;
};

/** Where a reply to this conversation goes on WhatsApp, or null when it is not a WhatsApp conversation. */
async function routeOf(tx: Database, conversationId: string): Promise<Route | null> {
  const rows = await tx.execute(sql`
    select ci.external_id as recipient, k.id as connection_id, c.whatsapp_window_opened_at as window_opened_at
    from conversations c
    join channel_identities ci on ci.contact_id = c.contact_id and ci.inbox_id = c.inbox_id and ci.channel = 'whatsapp'
    left join whatsapp_connections k on k.state = 'active' and k.inbox_id = c.inbox_id
    where c.id = ${conversationId}
    limit 1`);
  return (rows[0] as Route | undefined) ?? null;
}

/**
 * Refuses a person's reply that WhatsApp would never carry, before anything is written: once saved it reads as an
 * answer, and nobody would look again.
 */
export async function requireWhatsAppCanSend(tx: Database, conversationId: string): Promise<void> {
  const route = await routeOf(tx, conversationId);
  if (!route) return;
  if (!route.connection_id) {
    throw new AppError("whatsapp_not_connected", 409, "Not sent: this inbox's WhatsApp number is not connected. A manager can connect it again in Settings, Channels.");
  }
  if (!whatsAppWindow(route.window_opened_at).open) {
    throw new AppError("whatsapp_window_closed", 409, "Not sent: they last wrote more than 24 hours ago, and WhatsApp takes no reply after that. Reach them another way, or leave a note.");
  }
}

/** Never for an internal note: sending one to the customer's phone cannot be taken back. */
export async function recordWhatsApp(
  tx: Database,
  conversationId: string,
  input: { messageId: string; kind: "outgoing" | "note" },
): Promise<void> {
  if (input.kind === "note") return;
  const route = await routeOf(tx, conversationId);
  if (!route) return;
  if (!route.connection_id || !whatsAppWindow(route.window_opened_at).open) {
    return whatsAppUndelivered(tx, { conversationId, messageId: input.messageId, reason: route.connection_id ? "window_closed" : "not_connected" });
  }
  await tx.execute(sql`
    insert into whatsapp_deliveries (id, connection_id, conversation_id, message_id, kind, recipient, dedupe_key)
    values (${randomUUID()}, ${route.connection_id}, ${conversationId}, ${input.messageId}::uuid, 'text', ${route.recipient},
      ${`text:${input.messageId}`})
    on conflict (dedupe_key) do nothing`);
}

/** A reply WhatsApp did not carry: said in the conversation, which waits for somebody again. */
export async function whatsAppUndelivered(tx: Database, input: { conversationId: string; messageId: string | null; reason: string }): Promise<void> {
  const why = input.reason === "window_closed" ? "they last wrote more than 24 hours ago, and WhatsApp takes no reply after that"
    : input.reason === "not_connected" || input.reason === "disconnected" ? "this inbox's WhatsApp number is not connected"
    : "WhatsApp did not take it";
  await noteUndelivered(tx, {
    conversationId: input.conversationId, messageId: input.messageId, action: "whatsapp_reply_failed", reason: input.reason,
    note: `The last reply did not reach them on WhatsApp: ${why}. Reach them another way, or answer when they write again.`,
  });
}
