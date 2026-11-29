import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { sendStaffMessage } from "@/lib/domain/staff";
import { AppError } from "@/lib/errors";
import type { SlackBackend } from "./backend";
import { resolveSlackAuthor } from "./identity";
import { openSlackSecret } from "./secrets";
import type { AppRef, RelayNotice, RelayNoticeCode } from "./plan";
import { planSlackReply, slackTsDate, SLACK_REPLY_LATE_AFTER_MS, type ThreadReplyMode } from "./reply";
import type { ThreadEvent } from "./inbound";

// A message typed in a Slack thread, on its way to a visitor (spec §5.4's process table).
//
// Everything here runs in the worker, one inbound row per transaction, after the route has already decided the
// message is worth keeping. The order of the checks is the spec's and is load-bearing: each one's refusal names the
// real reason, and a person reading "ask an administrator for an account" when the actual problem is that somebody
// else holds the conversation would go and do the wrong thing.
//
// It fails closed throughout. A reply only reaches a visitor when every check passed; anything else is kept as a
// note, or refused, and in both cases the author is told in the thread.

/** What the inbound row's body carries for a thread event, as acceptance wrote it. */
export type ThreadInbound = ThreadEvent & { conversationId: string; inboxId: string };

export type RelayResult = {
  /** `failed` is the one state the worker does not retry by itself; `releaseSlackInbound` is what revives it. */
  state: "done" | "ignored" | "refused" | "failed";
  outcome: string;
  /** Queued after the transaction commits, so a notice is never posted about a relay that rolled back. */
  notice?: RelayNotice & { conversationId: string; inboxId: string; channelKey: string; connectionId: string };
};

type ConnectionRow = { id: string; team_id: string; bot_token_box: string | null };
type SettingsRow = { thread_replies: ThreadReplyMode; channel_id: string | null };

/**
 * One thread event.
 *
 * `db` is the worker's pool, not a transaction: `sendStaffMessage` opens its own, and the conversation lock it takes
 * is the one that matters. The inbound row's state is written by the caller.
 */
export async function relayThreadEvent(
  db: Database,
  backend: SlackBackend,
  row: { id: string; connection_id: string; kind: "reply" | "edit" | "delete"; body: ThreadInbound },
  now: number = Date.now(),
): Promise<RelayResult> {
  const event = row.body;
  const connections = await db.execute(sql`
    select id, team_id, bot_token_box from slack_connections where id = ${row.connection_id} and state = 'active'`);
  const connection = connections[0] as ConnectionRow | undefined;
  const token = connection?.bot_token_box ? openSlackSecret(connection.bot_token_box) : null;
  // No usable token (revoked, or a box this server cannot open after a restore): nothing can be resolved and no
  // notice could be posted either. `failed` rather than `ignored`, so the row leaves `pending` — a row that can
  // never be processed must not be re-read every turn at the head of the queue — and `releaseSlackInbound` puts it
  // back when working credentials are pasted. Somebody typed this to a customer; it is not thrown away.
  if (!connection || !token) return { state: "failed", outcome: "no_connection" };

  const settingsRows = await db.execute(sql`
    select thread_replies, channel_id from slack_inbox_settings where inbox_id = ${event.inboxId}`);
  const settings = settingsRows[0] as SettingsRow | undefined;
  const channelKey = settings?.channel_id ?? event.channel;

  // `ts` defaults to the message being answered, so two messages refused for the same reason in one conversation
  // get two notices rather than colliding on the dedupe key and leaving the second one silent.
  const notice = (code: RelayNoticeCode, ts: string | null = event.ts): RelayResult => ({
    state: "refused",
    outcome: code,
    notice: {
      code, slackUserId: event.slackUserId, ts,
      conversationId: event.conversationId, inboxId: event.inboxId, channelKey, connectionId: connection.id,
    },
  });

  // An edit or a delete of something already relayed changes nothing in Culpeo: the visitor has the original, and
  // rewriting history in their chat would be worse than telling the author to send a correction.
  if (row.kind !== "reply") return notice(row.kind);

  const mode: ThreadReplyMode = settings?.thread_replies ?? "off";
  // Checked before the author is resolved: an inbox with replying off should not spend a users.info call, and the
  // refusal is about the inbox rather than the person.
  if (mode === "off") return notice("replies_off");

  const author = await resolveSlackAuthor(db, backend, {
    connectionId: connection.id,
    teamId: connection.team_id,
    token,
    slackUserId: event.slackUserId,
    inboxId: event.inboxId,
    conversationId: event.conversationId,
    now,
  });
  if (author.outcome === "refused") {
    // Nothing is stored but the audit row (§5.4): no text, and no message the visitor could see.
    await db.execute(sql`
      insert into audit_events (id, conversation_id, action, details)
      values (${randomUUID()}, ${event.conversationId}, 'slack_relay_refused',
        ${JSON.stringify({ reason: author.reason, slackUserId: event.slackUserId, ts: event.ts })}::jsonb)`);
    return notice(author.reason);
  }

  const at = slackTsDate(event.ts);
  const late = at ? now - at.getTime() > SLACK_REPLY_LATE_AFTER_MS : false;
  const plan = planSlackReply({ raw: event.text, mode, hasFiles: event.hasFiles, late });
  if (plan.outcome === "refused") return notice(plan.reason);

  // A name-based id, so Slack redelivering the same event three times relays one message: `sendStaffMessage`'s own
  // idempotency reads it, and two workers racing on the same row land on the same value.
  const requestId = relayRequestId(connection.team_id, event.channel, event.ts);
  const kind = plan.outcome === "reply" ? "outgoing" : "note";

  // Read under no lock, then handed to sendStaffMessage, which takes the conversation lock and refuses on a
  // mismatch. One retry: a version that moved between the read and the lock is ordinary contention, not a conflict
  // a person needs to hear about.
  for (let attempt = 0; attempt < 2; attempt++) {
    const versions = await db.execute(sql`select version, assignee_id from conversations where id = ${event.conversationId}`);
    const current = versions[0] as { version: number; assignee_id: string | null } | undefined;
    if (!current) return { state: "ignored", outcome: "conversation_gone" };
    // Checked here as well as in the domain, so the refusal names who holds it rather than being a bare 409.
    if (kind === "outgoing" && current.assignee_id && current.assignee_id !== author.actor.id) return notice("owned");

    try {
      await sendStaffMessage(db, author.actor, event.conversationId, {
        body: plan.body, kind, requestId, expectedVersion: current.version, source: "slack",
      });
      await db.execute(sql`
        insert into audit_events (id, conversation_id, actor_user_id, action, details)
        values (${randomUUID()}, ${event.conversationId}, ${author.actor.id}::uuid,
          ${kind === "outgoing" ? "slack_reply_relayed" : "slack_note_relayed"},
          ${JSON.stringify({ slackUserId: event.slackUserId, ts: event.ts, ...(plan.outcome === "note" ? { reason: plan.reason } : {}) })}::jsonb)`);
      // A note the author did not ask for is explained; one they asked for with `note:` needs no notice.
      if (plan.outcome === "note" && (plan.reason === "mention" || plan.reason === "late")) {
        return { state: "done", outcome: `note_${plan.reason}`, notice: {
          code: plan.reason, slackUserId: event.slackUserId, ts: event.ts,
          conversationId: event.conversationId, inboxId: event.inboxId, channelKey, connectionId: connection.id,
        } };
      }
      return { state: "done", outcome: plan.outcome === "reply" ? "relayed" : "noted" };
    } catch (error) {
      const code = error instanceof AppError ? error.code : null;
      if (code === "conversation_changed" && attempt === 0) continue;
      if (code === "conversation_owned") return notice("owned");
      if (code === "idempotency_conflict") return { state: "ignored", outcome: "already_relayed" };
      // An unknown failure leaves the row to be retried rather than silently dropping somebody's reply.
      throw error;
    }
  }
  return { state: "ignored", outcome: "contended" };
}

/**
 * A stable id for one Slack message, so a redelivery cannot send twice.
 *
 * Name-based (RFC 4122 §4.3 in spirit, built from a digest) rather than random, because the whole point is that two
 * independent workers processing the same event compute the same value.
 */
export function relayRequestId(teamId: string, channel: string, ts: string): string {
  return uuidFrom(`slack:${teamId}:${channel}:${ts}`);
}

function uuidFrom(name: string): string {
  // SHA-1 of the name, shaped into a v5-looking UUID. `messages.request_id` is a uuid column, so the shape matters;
  // the namespace is this product and is fixed, so a digest of the name alone is collision-free here.
  const hash = createHash("sha1").update(name).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** The notice a relay decided on, as a delivery the outbox will post into the thread. */
export async function queueRelayNotice(db: Database, notice: NonNullable<RelayResult["notice"]>): Promise<void> {
  const ref: AppRef = { notice: { code: notice.code, slackUserId: notice.slackUserId, ts: notice.ts ?? null } };
  // One notice per message per code: a redelivered event must not stack three identical lines in the thread.
  const dedupeKey = `refusal:${notice.conversationId}:${notice.ts ?? "none"}:${notice.code}`;
  await db.execute(sql`
    insert into slack_deliveries (id, connection_id, inbox_id, conversation_id, target, channel_key, kind, ref, dedupe_key, state)
    values (${randomUUID()}, ${notice.connectionId}, ${notice.inboxId}, ${notice.conversationId}, 'app', ${notice.channelKey},
      'refusal', ${JSON.stringify(ref)}::jsonb, ${dedupeKey}, 'pending')
    on conflict (dedupe_key) do nothing`);
}
