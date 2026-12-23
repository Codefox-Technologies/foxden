import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { enqueueAgentRun } from "@/lib/ai/agent";
import type { Database } from "@/lib/db/client";
import { recordSlack } from "@/lib/slack/record";
import { announceConversationOpened } from "@/lib/suite-events/conversations";
import { notify } from "./notifications";
import { noteOwnerLookup } from "./owner-notice";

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
  /** False where only a person answers (email): no agent run is queued. */
  agentAnswers?: boolean;
  /** False where the sender is not who they say as far as anyone can tell: no client's owner is told they wrote. */
  senderChecked?: boolean;
};

/**
 * Caller is inside the transaction that owns the conversation lock. The order matters: the message exists before
 * anything references it, a resolved conversation is reopened, and the agent is enqueued last so a run never sees a
 * conversation mid-update.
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
  // The suite hears that a conversation started (ids and the channel, never the message); inert without Admin.
  if (input.isNew) await announceConversationOpened(tx, input.conversationId);
  if (input.isNew && input.senderChecked !== false) await noteOwnerLookup(tx, input.conversationId);
  if (input.agentAnswers !== false) await enqueueAgentRun(tx, input.conversationId);
  return { messageId };
}
