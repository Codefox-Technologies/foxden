import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { enqueueAgentRun } from "@/lib/ai/agent";
import type { Database } from "@/lib/db/client";
import { recordSlack } from "@/lib/slack/record";
import { notify } from "./notifications";

// What happens to a conversation when a customer writes, whatever channel they wrote from.
//
// Extracted when WhatsApp arrived as a second inbound channel (0021). Before that this was the tail of
// `sendVisitorMessage` and nowhere else, which was fine while the web widget was the only way in. With two channels
// it has to be one function: these five steps are a unit, and the failure mode of two copies is that somebody adds
// a sixth step to one of them. The agent not being enqueued on one channel, or Slack not being told, is exactly the
// kind of bug that only shows up for the customers using the newer channel.
//
// What stays with each caller is identity and idempotency, because those genuinely differ: the web widget has a
// session token and dedupes per session, where WhatsApp has a phone number and dedupes on Meta's message id.

export type IncomingMessage = {
  conversationId: string;
  body: string;
  /** The contact's name as the channel knows it, shown as the message's author. */
  authorName: string;
  /** The web widget's session, or null for a channel that has none. */
  visitorSessionId: string | null;
  requestId: string;
  /** Whether this message created the conversation, and whether it reopened a resolved one — what Slack is told. */
  isNew: boolean;
  reopened: boolean;
};

/**
 * Append the message, move the conversation on, and tell everything that needs to know.
 *
 * Caller is inside the transaction that owns the conversation lock. The order matters: the message exists before
 * anything references it, the conversation is reopened if it had been resolved, and the agent is enqueued last so a
 * run never sees a conversation mid-update.
 */
export async function appendIncomingMessage(tx: Database, input: IncomingMessage): Promise<{ messageId: string }> {
  const messageId = randomUUID();
  await tx.execute(sql`
    insert into messages (id, conversation_id, kind, body, author_name, visitor_session_id, request_id)
    values (${messageId}, ${input.conversationId}, 'incoming', ${input.body}, ${input.authorName},
      ${input.visitorSessionId}::uuid, ${input.requestId}::uuid)
  `);
  await tx.execute(sql`
    update conversations set status = case when status = 'resolved' then 'open' else status end,
      preview = ${input.body}, waiting_since = coalesce(waiting_since, now()),
      version = version + 1, updated_at = now()
    where id = ${input.conversationId}
  `);
  await tx.execute(sql`
    insert into audit_events (id, conversation_id, action, details)
    values (${randomUUID()}, ${input.conversationId}, 'visitor_message_received', ${JSON.stringify({ messageId })}::jsonb)
  `);
  await recordSlack(tx, input.conversationId, {
    change: "visitor_message", messageId, isNew: input.isNew, reopened: input.reopened,
  });
  // The bell: a new conversation tells everyone who can see its inbox; a later line tells whoever holds it, or the
  // whole team while nobody does (the agent's own conversations wait for its handoff instead).
  await notify(tx, {
    kind: input.isNew ? "conversation_new" : "visitor_replied",
    conversationId: input.conversationId,
    actorName: input.authorName,
    to: input.isNew ? "everyone" : "holder",
  });
  await enqueueAgentRun(tx, input.conversationId);
  return { messageId };
}
