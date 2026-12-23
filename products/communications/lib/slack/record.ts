import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { planSlack, type SlackChange } from "./plan";
import { contentLevel } from "./stored";

type Row = {
  inbox_id: string;
  handled_by: "agent" | "people";
  delivery: string;
  content: string;
  channel_id: string | null;
  channel_state: string;
  connection_id: string | null;
  connection_state: string | null;
  thread_connection_id: string | null;
  thread_channel_id: string | null;
};

/**
 * Called inside the transaction that made a conversation change, so the deliveries commit or roll back with it. It
 * never talks to Slack; the worker does.
 */
export async function recordSlack(tx: Database, conversationId: string, change: SlackChange): Promise<void> {
  const rows = await tx.execute(sql`
    select c.inbox_id, c.handled_by, s.delivery, s.content, s.channel_id, s.channel_state,
      k.id as connection_id, k.state as connection_state, t.connection_id as thread_connection_id, t.channel_id as thread_channel_id
    from conversations c join slack_inbox_settings s on s.inbox_id = c.inbox_id
    left join slack_connections k on k.state <> 'disconnected'
    left join slack_threads t on t.conversation_id = c.id
    where c.id = ${conversationId}`);
  const row = rows[0] as Row | undefined;
  if (!row || row.delivery !== "app") return;
  // An app inbox with no Slack app connected has nothing to post with; the settings page says so.
  if (!row.connection_id || !row.channel_id) return;
  // A thread opened in a workspace this instance no longer uses is not continued: a new one opens.
  const thread = row.thread_connection_id === row.connection_id && row.thread_channel_id ? { channelId: row.thread_channel_id } : null;
  let messages = 0;
  let latestMessageId: string | null = null;
  if (!thread) {
    const counted = await tx.execute(sql`
      select count(*)::int as n, (select id from messages where conversation_id = ${conversationId} order by created_at desc, id desc limit 1) as latest
      from messages where conversation_id = ${conversationId}`);
    messages = Number(counted[0]?.n ?? 0);
    latestMessageId = (counted[0]?.latest as string | null | undefined) ?? null;
  }
  const planned = planSlack({
    conversation: { id: conversationId, handledBy: row.handled_by },
    change,
    app: { content: contentLevel(row.content), channelId: row.channel_id, thread, messages, latestMessageId },
  });
  if (!planned.length) return;
  const handoffMessage = change.change === "handoff" && !change.messageId ? await latestVisitorMessage(tx, conversationId) : null;
  for (const delivery of planned) {
    if (delivery.opens) {
      const messageId = delivery.opens.messageId ?? handoffMessage;
      await tx.execute(sql`
        insert into slack_threads (conversation_id, connection_id, channel_id, opened_reason, opened_message_id)
        values (${conversationId}, ${row.connection_id}, ${delivery.channelKey}, ${delivery.opens.reason}, ${messageId})
        on conflict (conversation_id) do update set connection_id = excluded.connection_id, channel_id = excluded.channel_id, thread_ts = null,
          opened_reason = excluded.opened_reason, opened_message_id = excluded.opened_message_id, card_rendered_version = 0, created_at = now()`);
    }
    // Held with the reason it waits, so the fix that applies (a new token, or Check on this channel) releases it.
    const hold = row.connection_state !== "active" ? row.connection_state : row.channel_state === "missing" && delivery.channelKey === row.channel_id ? "channel_missing" : null;
    const ref = delivery.opens && !delivery.ref.messageId ? { ...delivery.ref, messageId: handoffMessage } : delivery.ref;
    // A card already waiting is the same card: it is rendered from the conversation as it stands when it is sent.
    await tx.execute(sql`
      insert into slack_deliveries (id, connection_id, inbox_id, conversation_id, target, channel_key, kind, ref, dedupe_key, state, last_error)
      values (${randomUUID()}, ${row.connection_id}, ${row.inbox_id}, ${conversationId}, 'app', ${delivery.channelKey}, ${delivery.kind}, ${JSON.stringify(ref)}::jsonb, ${delivery.dedupeKey}, ${hold ? "held" : "pending"}, ${hold})
      on conflict do nothing`);
  }
}

async function latestVisitorMessage(tx: Database, conversationId: string): Promise<string | null> {
  const latest = await tx.execute(sql`select id from messages where conversation_id = ${conversationId} and kind = 'incoming' order by created_at desc, id desc limit 1`);
  return latest[0] ? String(latest[0].id) : null;
}
