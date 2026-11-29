import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { returnToAgent } from "@/lib/ai/agent";
import { autoActive } from "@/lib/ai/policy";
import type { Database } from "@/lib/db/client";
import { updateConversation } from "@/lib/domain/staff";
import { AppError } from "@/lib/errors";
import type { SlackBackend } from "./backend";
import { resolveSlackAuthor } from "./identity";
import type { ClickEvent } from "./inbound";
import type { ClickRefusalCode, SlackClickAction } from "./plan";
import { clickRefusalWords } from "./render";
import { openSlackSecret } from "./secrets";

// A card's button, pressed (spec §5.4's Clicks section).
//
// A click is an **intent applied to the current state**, never an edit of the state the card showed. The card in a
// channel is as old as the last time it was updated, and somebody may have resolved or taken the conversation in
// between; so the worker reads the conversation as it stands, asks whether the intent still means anything, and
// then calls the same domain function the inbox calls. The rules about who may do what live there and are not
// repeated here.
//
// Nothing a click does is Culpeo-only: every button is an action a person with the same access could take in the
// inbox, which is why the gate is simply "is this Slack member a Culpeo account that holds this inbox" — the same
// gate a relayed reply crosses, through the same resolver.

/** What the inbound row's body carries for a click, as acceptance wrote it. */
export type ClickInbound = ClickEvent & { inboxId: string };

export type ClickResult = { state: "done" | "ignored" | "refused" | "failed"; outcome: string };

/** The conversation as the worker found it, in the terms §5.4's button table is written in. */
export type ClickState = {
  resolved: boolean;
  agentHolds: boolean;
  canReturnToAgent: boolean;
  /** The clicker already holds this conversation. */
  mine: boolean;
};

/**
 * Why this intent no longer means anything, or null — §5.4's button table read backwards, which is what "after
 * checking the action still makes sense" comes to.
 *
 * Take over and Assign to me are one intent (`plan.ts`), so neither is refused for being the label the other card
 * state would have drawn: making a conversation yours is just as valid when people hold it as when the agent does,
 * and taking it from a colleague is what Assign to me is *for* (§6.7's refusal offers exactly that). The one state
 * in which it means nothing is when it is already yours.
 */
export function clickRefusal(action: SlackClickAction, state: ClickState): ClickRefusalCode | null {
  switch (action) {
    case "take_over":
    case "assign_me":
      return state.mine ? "mine" : null;
    case "resolve":
      return state.resolved ? "resolved" : null;
    case "return_to_agent":
      if (state.agentHolds) return "with_agent";
      return state.resolved || !state.canReturnToAgent ? "not_auto" : null;
  }
}

type ConnectionRow = { id: string; team_id: string; bot_token_box: string | null };
type ConversationRow = { version: number; status: string; handled_by: string; assignee_id: string | null; inbox_id: string };

/**
 * One click.
 *
 * `db` is the worker's pool: the domain functions open their own transaction and take the conversation lock, which
 * is the one that matters. The inbound row's state is written by the caller from what this returns.
 */
export async function applySlackClick(
  db: Database,
  backend: SlackBackend,
  row: { id: string; connection_id: string; body: ClickInbound },
  now: number = Date.now(),
): Promise<ClickResult> {
  const click = row.body;
  const connections = await db.execute(sql`
    select id, team_id, bot_token_box from slack_connections where id = ${row.connection_id} and state = 'active'`);
  const connection = connections[0] as ConnectionRow | undefined;
  const token = connection?.bot_token_box ? openSlackSecret(connection.bot_token_box) : null;
  // Without a usable token the clicker cannot even be identified, and no answer could reach them either. Kept the
  // same way a reply is (lib/slack/relay.ts): `failed`, and released by the credentials that fix it.
  if (!connection || !token) return { state: "failed", outcome: "no_connection" };

  /**
   * The answer the clicker reads, and nobody else. Its failures are swallowed on purpose: a `response_url` lasts
   * 30 minutes (Appendix A §4), so there is nothing useful to retry, and a click that was applied must not be
   * recorded as failed because Slack would not take the sentence about it.
   */
  const answer = async (code: ClickRefusalCode): Promise<void> => {
    if (!click.responseUrl) return;
    const inbox = await db.execute(sql`select name from inboxes where id = ${click.inboxId} limit 1`);
    await backend
      .respond(click.responseUrl, { text: clickRefusalWords(code, { inboxName: String(inbox[0]?.name ?? "this") }) })
      .catch(() => undefined);
  };

  const author = await resolveSlackAuthor(db, backend, {
    connectionId: connection.id,
    teamId: connection.team_id,
    token,
    slackUserId: click.slackUserId,
    inboxId: click.inboxId,
    conversationId: click.conversationId,
    now,
  });
  if (author.outcome === "refused") {
    // The same audit row a refused reply writes, and for the same reason: somebody outside the inbox pressing
    // buttons on a customer's conversation is worth a trace. Reason and ids only, as §9.3 says.
    await db.execute(sql`
      insert into audit_events (id, conversation_id, action, details)
      values (${randomUUID()}, ${click.conversationId}, 'slack_relay_refused',
        ${JSON.stringify({ reason: author.reason, slackUserId: click.slackUserId, ts: click.ts, click: click.action })}::jsonb)`);
    await answer(author.reason);
    return { state: "refused", outcome: author.reason };
  }

  // One retry: a version that moved between the read and the lock is ordinary contention (two people pressing at
  // once), not something a person needs to be told about.
  for (let attempt = 0; attempt < 2; attempt++) {
    const rows = await db.execute(sql`
      select version, status, handled_by, assignee_id, inbox_id from conversations where id = ${click.conversationId}`);
    const current = rows[0] as ConversationRow | undefined;
    if (!current) {
      await answer("gone");
      return { state: "refused", outcome: "gone" };
    }
    const { active } = await autoActive(db, String(current.inbox_id));
    const refusal = clickRefusal(click.action, {
      resolved: current.status === "resolved",
      agentHolds: current.handled_by === "agent",
      canReturnToAgent: active,
      mine: current.assignee_id === author.actor.id,
    });
    if (refusal) {
      await answer(refusal);
      // The card drew a button that no longer applies, so it is out of date: rebuilt from the conversation as it
      // now stands, in the channel, where everyone reading it sees the same thing (§5.4).
      await queueCardRefresh(db, connection.id, click);
      return { state: "refused", outcome: refusal };
    }
    try {
      const expectedVersion = Number(current.version);
      if (click.action === "return_to_agent") {
        await returnToAgent(db, author.actor, click.conversationId, expectedVersion);
      } else if (click.action === "resolve") {
        await updateConversation(db, author.actor, click.conversationId, { expectedVersion, status: "resolved" });
      } else {
        await updateConversation(db, author.actor, click.conversationId, { expectedVersion, assigneeId: author.actor.id });
      }
    } catch (error) {
      const code = error instanceof AppError ? error.code : null;
      if (code === "conversation_changed" && attempt === 0) continue;
      // Auto mode turned off between the check above and the lock: the words are the same as for a card that
      // never offered the button.
      if (code === "auto_not_enabled") {
        await answer("not_auto");
        await queueCardRefresh(db, connection.id, click);
        return { state: "refused", outcome: "not_auto" };
      }
      // An unknown failure leaves the press to be recorded as failed rather than silently swallowed.
      throw error;
    }
    await db.execute(sql`
      insert into audit_events (id, conversation_id, actor_user_id, action, details)
      values (${randomUUID()}, ${click.conversationId}, ${author.actor.id}::uuid, 'slack_action',
        ${JSON.stringify({ action: click.action, slackUserId: click.slackUserId, ts: click.ts })}::jsonb)`);
    return { state: "done", outcome: click.action };
  }
  return { state: "ignored", outcome: "contended" };
}

/** A card update, coalesced by the one-pending-card index like every other (spec §5.3). */
async function queueCardRefresh(db: Database, connectionId: string, click: ClickInbound): Promise<void> {
  await db.execute(sql`
    insert into slack_deliveries (id, connection_id, inbox_id, conversation_id, target, channel_key, kind, ref, state)
    values (${randomUUID()}, ${connectionId}, ${click.inboxId}, ${click.conversationId}, 'app', ${click.channel}, 'card', '{}'::jsonb, 'pending')
    on conflict do nothing`);
}
