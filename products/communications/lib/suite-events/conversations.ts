import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { emitSuiteEvent, suiteEventsConfig } from "./emit";

/**
 * Ids and facts only, never a message, a name or an address: a reader that wants those uses Culpeo's tools,
 * under its own access.
 * A conversation opens once, so that event's id is derived from the conversation; it can be resolved again, so that
 * one's is derived from the audit entry. The outbox's key absorbs a repeat.
 * A failure is logged and kept inside a savepoint: the feed must never cost a customer their message or a
 * person their change.
 */
const eventId = (prefix: string, uuid: string) => `${prefix}_${uuid.replaceAll("-", "")}`;
export const conversationOpenedEventId = (conversationId: string) => eventId("copn", conversationId);
export const conversationResolvedEventId = (auditId: string) => eventId("cres", auditId);

async function announce(tx: Database, write: (sp: Database) => Promise<unknown>): Promise<void> {
  if (!suiteEventsConfig()) return;
  try {
    await tx.transaction(async (sp) => {
      await write(sp as unknown as Database);
    });
  } catch {
    console.error("suite_event_emit_failed");
  }
}

/** A customer's first message created this conversation. Called inside the transaction that created it. */
export async function announceConversationOpened(tx: Database, conversationId: string): Promise<void> {
  await announce(tx, async (sp) => {
    // The channel is the contact's identity in that inbox, as the inbox list and Overview read it; a conversation
    // seeded without one is a web chat.
    const rows = await sp.execute(sql`
      select c.inbox_id, coalesce(ci.channel, 'web') as channel
      from conversations c
      left join lateral (
        select ci.channel from channel_identities ci
        where ci.inbox_id = c.inbox_id and ci.contact_id = c.contact_id
        order by ci.created_at, ci.id limit 1
      ) ci on true
      where c.id = ${conversationId}
    `);
    const row = rows[0] as { inbox_id: string; channel: string } | undefined;
    if (!row) return;
    await emitSuiteEvent(sp, {
      type: "culpeo.conversation.opened",
      eventId: conversationOpenedEventId(conversationId),
      subject: { conversationId, inboxId: row.inbox_id },
      data: { channel: row.channel },
    });
  });
}

/** A person moved this conversation to resolved. Called inside the transaction of that change, with its audit entry's id. */
export async function announceConversationResolved(tx: Database, input: {
  conversationId: string; inboxId: string; channel: string; openedAt: Date | string; auditId: string;
}): Promise<void> {
  await announce(tx, (sp) => emitSuiteEvent(sp, {
    type: "culpeo.conversation.resolved",
    eventId: conversationResolvedEventId(input.auditId),
    subject: { conversationId: input.conversationId, inboxId: input.inboxId },
    data: { channel: input.channel, openedAt: new Date(input.openedAt).toISOString() },
  }));
}
