import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import { sql } from "drizzle-orm";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import type { SlackBackend, WebApiOutcome, WebhookOutcome } from "./backend";
import { blockKitProblems, type SlackMessage } from "./block-kit";
import { CHANNEL_HOLD_CODES } from "./direct";
import { resolveGroupMention } from "./mention";
import type { AppKind, AppRef, NoticeRef } from "./plan";
import { renderTestNotice, renderWebhookNotice, type SlackContent, type SlackMention } from "./render";
import { openSlackSecret } from "./secrets";
import { cardMessage, isMirror, threadMessage, type InboxApp, type ThreadRow } from "./views";

// The worker side of the outbox (spec §5.3, §5.5): claiming, pacing, ordering, retries and holding. Every rule that
// keeps two workers from double-posting lives in the claim, under row locks, so any number of workers is safe.
//
// The claim is not the suite's shared job lease (`@codefox/shared/jobs/outbox.ts`) and should not become it: it
// picks by conversation order (nothing earlier of the conversation still open), takes a per-channel pacing row in the
// same transaction, and claims one row at a time, none of which a `job_outbox` lease has. The retry schedule is the
// shared one (`SLACK_RETRY`).
//
// These are fixed rather than settings because they are coupled to Slack's limits and to each other (spec §4):
export const PACE_MS = 1_100; // about one post per second per channel, webhooks included (Appendix A §5)
export const CARD_PACE_MS = 1_500; // card updates (chat.update, Tier 3): at most 40 a minute per workspace
export const BACKOFF_FIRST_MS = 1_000;
export const BACKOFF_MAX_MS = 5 * 60_000;
export const BACKOFF_JITTER = 0.2;
export const DEAD_AFTER_HOURS = 24;
export const LEASE_SECONDS = 60; // a claim older than this crashed mid-send: its post is uncertain
export const SENT_RETENTION_DAYS = 30;
export const INBOUND_RETENTION_DAYS = 7;
// A parent whose post timed out waits this long for its own echo before posting again (spec §5.3).
export const ECHO_WAIT_MS = 120_000;
// Card updates share one pacing row per workspace rather than the channel's.
export const UPDATES_CHANNEL = "chat.update";

export const SLACK_RETRY: RetryPolicy = { baseMs: BACKOFF_FIRST_MS, capMs: BACKOFF_MAX_MS, jitter: BACKOFF_JITTER, honourRetryAfter: true };

/** 1 s doubling to 5 min, ±20% (never past 5 min), or Slack's Retry-After when that is longer. `attempts` counts this failure. */
export function backoffMs(attempts: number, retryAfterMs = 0, random: () => number = Math.random): number {
  return retryDelayMs(SLACK_RETRY, attempts, { retryAfterMs, random });
}

/** How long a channel stays closed after a post: the pace, or Slack's Retry-After when it asked for longer. */
export function pacingDelayMs(retryAfterMs = 0, paceMs = PACE_MS): number {
  return Math.max(paceMs, retryAfterMs);
}

type Claimed = {
  id: string;
  inbox_id: string;
  conversation_id: string | null;
  connection_id: string | null;
  target: "app" | "webhook";
  kind: string;
  channel_key: string;
  connection_key: string;
  pace_key: string;
  ref: Record<string, unknown>;
  attempts: number;
  created_at: Date | string;
  old: boolean;
};

type AppResult = WebApiOutcome<{ ts: string }> | { kind: "held"; code: string };
type Outcome = WebhookOutcome | AppResult | { kind: "cancelled"; code: string } | { kind: "unreadable" } | { kind: "dead"; code: string };

function workerName(): string {
  return `${hostname()}:${process.pid}`.slice(0, 120);
}

/**
 * Up to `limit` deliveries, each claimed in its own short transaction and sent outside it. A delivery is eligible
 * when it is due and nothing earlier of its conversation is still pending, sending, failed or held, so a
 * conversation's posts arrive in the order it produced them and every reply waits for its parent; and only when its
 * channel's pacing row says the channel is free, which the claim moves ahead (1.1 s for a post, 1.5 s on the
 * workspace's row for a card update). Returns how many it handled.
 */
export async function processSlackDeliveries(db: Database, backend: SlackBackend, options: { limit?: number; worker?: string } = {}): Promise<number> {
  const worker = options.worker ?? workerName();
  let handled = 0;
  for (let i = 0; i < (options.limit ?? 10); i++) {
    const claimed = await claimNext(db, worker);
    if (!claimed) break;
    await deliver(db, backend, claimed, worker);
    handled++;
  }
  return handled;
}

async function claimNext(db: Database, worker: string): Promise<Claimed | null> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const candidates = (await tx.execute(sql`
      select d.id, d.inbox_id, d.conversation_id, d.connection_id, d.target, d.kind, d.channel_key,
        coalesce(d.connection_id::text, d.target) as connection_key,
        case when d.kind = 'card' then ${UPDATES_CHANNEL} else d.channel_key end as pace_key,
        d.ref, d.attempts, d.created_at, d.created_at < clock_timestamp() - make_interval(hours => ${DEAD_AFTER_HOURS}) as old
      from slack_deliveries d
      where d.state in ('pending', 'failed') and d.next_attempt_at <= clock_timestamp()
        and not exists (
          select 1 from slack_deliveries p
          where p.conversation_id = d.conversation_id and p.seq < d.seq and p.state in ('pending', 'sending', 'failed', 'held'))
      order by d.seq
      limit 25
      for update of d skip locked`)) as unknown as Claimed[];
    const closed = new Set<string>();
    for (const candidate of candidates) {
      const channel = `${candidate.connection_key}\u0000${candidate.pace_key}`;
      if (closed.has(channel)) continue;
      await tx.execute(sql`insert into slack_pacing (connection_key, channel_key) values (${candidate.connection_key}, ${candidate.pace_key}) on conflict do nothing`);
      // Another worker holding the row is posting to this channel right now: skip it rather than wait.
      const pace = await tx.execute(sql`
        select next_post_at <= clock_timestamp() as open from slack_pacing
        where connection_key = ${candidate.connection_key} and channel_key = ${candidate.pace_key} for update skip locked`);
      if (!pace[0]?.open) {
        closed.add(channel);
        continue;
      }
      const paceMs = candidate.kind === "card" ? CARD_PACE_MS : PACE_MS;
      await tx.execute(sql`
        update slack_pacing set next_post_at = clock_timestamp() + make_interval(secs => ${pacingDelayMs(0, paceMs) / 1_000})
        where connection_key = ${candidate.connection_key} and channel_key = ${candidate.pace_key}`);
      await tx.execute(sql`update slack_deliveries set state = 'sending', locked_at = clock_timestamp(), locked_by = ${worker} where id = ${candidate.id}`);
      return candidate;
    }
    return null;
  });
}

async function deliver(db: Database, backend: SlackBackend, claimed: Claimed, worker: string): Promise<void> {
  if (claimed.target === "app") return deliverApp(db, backend, claimed, worker);
  return deliverWebhook(db, backend, claimed, worker);
}

type InboxSlack = { inbox_name: string; delivery: string | null; webhook_url_box: string | null; content: SlackContent; mention: SlackMention["kind"]; mention_group_id: string | null; mention_user_id: string | null };

async function deliverWebhook(db: Database, backend: SlackBackend, claimed: Claimed, worker: string): Promise<void> {
  const rows = await db.execute(sql`
    select i.name as inbox_name, s.delivery, s.webhook_url_box, coalesce(s.content, 'full') as content, coalesce(s.mention, 'none') as mention, s.mention_group_id, s.mention_user_id
    from inboxes i left join slack_inbox_settings s on s.inbox_id = i.id where i.id = ${claimed.inbox_id}`);
  const inbox = rows[0] as InboxSlack | undefined;
  // Turned off (or the URL removed) after this was queued: it is not sent, and says why.
  if (!inbox || inbox.delivery !== "webhook" || !inbox.webhook_url_box) return finish(db, claimed, worker, { kind: "cancelled", code: "delivery_off" });
  const url = openSlackSecret(inbox.webhook_url_box);
  if (!url) return finish(db, claimed, worker, { kind: "unreadable" });
  // A group mention is checked against the workspace first: one that names no group notifies nobody, so it falls
  // back to `@here` rather than posting a notice no human is told about (lib/slack/mention.ts).
  const mentioned = { ...inbox, ...(await resolveGroupMention(db, backend, claimed.inbox_id, inbox)) };
  let message: SlackMessage;
  try {
    message = await renderNotice(db, claimed, mentioned);
  } catch {
    return finish(db, claimed, worker, { kind: "dead", code: "render_failed" });
  }
  if (blockKitProblems(message).length) return finish(db, claimed, worker, { kind: "dead", code: "invalid_layout" });
  return finish(db, claimed, worker, await backend.postWebhook(url, message));
}

// Text is read here, at send time, under the inbox's current content level. At metadata the visitor's name and
// message are not even selected, so no later change to the renderer can leak them.
async function renderNotice(db: Database, claimed: Claimed, inbox: InboxSlack): Promise<SlackMessage> {
  const mention: SlackMention = { kind: inbox.mention, groupId: inbox.mention_group_id, userId: inbox.mention_user_id };
  const at = new Date(claimed.created_at);
  const baseUrl = config().BASE_URL;
  if (claimed.kind === "test") return renderTestNotice({ deliveryId: claimed.id, mention, inboxName: inbox.inbox_name, at, baseUrl });
  if (claimed.kind !== "webhook_notice" || !claimed.conversation_id) throw new Error("unknown_kind");
  const ref = claimed.ref as unknown as NoticeRef;
  let visitorName: string | null = null;
  let quote: string | null = null;
  if (inbox.content === "full") {
    const found = await db.execute(sql`
      select ct.name as visitor_name, (select m.body from messages m where m.id = ${ref.messageId}::uuid and m.conversation_id = c.id) as quote
      from conversations c join contacts ct on ct.id = c.contact_id where c.id = ${claimed.conversation_id}`);
    visitorName = (found[0]?.visitor_name as string | undefined) ?? null;
    quote = (found[0]?.quote as string | undefined) ?? null;
  }
  return renderWebhookNotice({
    deliveryId: claimed.id, event: ref.event, content: inbox.content, mention, inboxName: inbox.inbox_name,
    visitorName, quote, reason: ref.reason, at, conversationId: claimed.conversation_id, baseUrl,
  });
}

type AppContext = { kind: AppKind; heal: boolean; thread: ThreadRow | null; content: SlackContent | null };

/**
 * A thread delivery: the card as the thread's parent, or a post or card update in it. A delivery whose thread has no
 * parent at send time (its thread_open died or was discarded) becomes the parent itself, the card, followed by
 * "Conversation so far", so a lost parent heals on the conversation's next change (spec §5.3).
 */
async function deliverApp(db: Database, backend: SlackBackend, claimed: Claimed, worker: string): Promise<void> {
  const context: AppContext = { kind: claimed.kind as AppKind, heal: false, thread: null, content: null };
  const done = (outcome: Outcome) => finish(db, claimed, worker, outcome, context);
  const connections = await db.execute(sql`select state, bot_token_box from slack_connections where id = ${claimed.connection_id}`);
  const connection = connections[0] as { state: string; bot_token_box: string | null } | undefined;
  if (!connection || connection.state === "disconnected" || !connection.bot_token_box) return done({ kind: "cancelled", code: "disconnected" });
  if (connection.state !== "active") return done({ kind: "held", code: connection.state });
  const token = openSlackSecret(connection.bot_token_box);
  if (!token) return done({ kind: "unreadable" });
  const settings = await db.execute(sql`
    select i.name as inbox_name, s.delivery, coalesce(s.content, 'full') as content, coalesce(s.mention, 'none') as mention, s.mention_group_id, s.mention_user_id
    from inboxes i left join slack_inbox_settings s on s.inbox_id = i.id where i.id = ${claimed.inbox_id}`);
  const inbox = settings[0] as (InboxApp & { delivery: string | null }) | undefined;
  if (!inbox || inbox.delivery !== "app") return done({ kind: "cancelled", code: "delivery_off" });
  context.content = inbox.content;
  // Queued at full text before the inbox moved to metadata: it is never sent, so nothing written at full leaks.
  if (isMirror(context.kind) && inbox.content !== "full") return done({ kind: "cancelled", code: "content_changed" });
  const threads = await db.execute(sql`select channel_id, thread_ts, opened_reason, opened_message_id, connection_id from slack_threads where conversation_id = ${claimed.conversation_id}`);
  const thread = threads[0] as ThreadRow | undefined;
  if (!claimed.conversation_id || !thread || thread.connection_id !== claimed.connection_id) return done({ kind: "cancelled", code: "no_thread" });
  context.thread = thread;
  if (context.kind === "thread_open" && thread.thread_ts) return done({ kind: "cancelled", code: "already_open" });
  if (context.kind !== "thread_open" && !thread.thread_ts) {
    context.kind = "thread_open";
    context.heal = true;
  }
  const ref = claimed.ref as AppRef;
  // As for a webhook notice: a user group the workspace no longer has becomes `@here` (lib/slack/mention.ts).
  const mentioned = { ...inbox, ...(await resolveGroupMention(db, backend, claimed.inbox_id, inbox)) };
  let message: SlackMessage;
  try {
    message = context.kind === "thread_open" || context.kind === "card"
      ? await cardMessage(db, { deliveryId: claimed.id, conversationId: claimed.conversation_id, inboxId: claimed.inbox_id, inbox: mentioned, thread, initial: context.kind === "thread_open", mention: context.heal ? true : ref.mention === true })
      : await threadMessage(db, { deliveryId: claimed.id, conversationId: claimed.conversation_id, inboxId: claimed.inbox_id, kind: context.kind, ref, inbox: mentioned });
  } catch {
    return done({ kind: "dead", code: "render_failed" });
  }
  if (blockKitProblems(message).length) return done({ kind: "dead", code: "invalid_layout" });
  if (context.kind === "card") return done(await backend.update(token, { channel: thread.channel_id, ts: thread.thread_ts!, message }));
  if (context.kind === "thread_open") return done(await backend.post(token, { channel: thread.channel_id, message }));
  return done(await backend.post(token, { channel: thread.channel_id, threadTs: thread.thread_ts, broadcast: context.kind === "handoff" || context.kind === "reopened", message }));
}

/** Every delivery waiting on this inbox's webhook stops until the operator fixes it. Caller is in a transaction. */
export async function holdWebhook(tx: Database, inboxId: string, state: "rejected" | "unreadable", code: string): Promise<void> {
  const changed = await tx.execute(sql`
    update slack_inbox_settings set webhook_state = ${state}
    where inbox_id = ${inboxId} and webhook_state is distinct from ${state} returning inbox_id`);
  await tx.execute(sql`
    update slack_deliveries set state = 'held', last_error = ${code}, locked_at = null, locked_by = null
    where inbox_id = ${inboxId} and target = 'webhook' and kind <> 'test' and state in ('pending', 'failed')`);
  if (changed.length) {
    await tx.execute(sql`insert into audit_events (id, inbox_id, action, details)
      values (${randomUUID()}, ${inboxId}, 'slack_webhook_rejected', ${JSON.stringify({ state, code })}::jsonb)`);
  }
}

/** A fix (a new URL, or a post that got through) returns held deliveries to the queue, in their original order. */
export async function releaseWebhook(tx: Database, inboxId: string): Promise<void> {
  await tx.execute(sql`
    update slack_deliveries set state = 'pending', next_attempt_at = clock_timestamp()
    where inbox_id = ${inboxId} and target = 'webhook' and state = 'held'`);
}

const channelHold = () => sql.join(CHANNEL_HOLD_CODES.map((code) => sql`${code}`), sql`, `);

/**
 * Slack stopped taking the app's token (revoked, uninstalled, a scope removed) or this server cannot open it: every
 * thread delivery holds, attempts untouched, until a working token is pasted. Caller is in a transaction.
 */
export async function holdConnection(tx: Database, connectionId: string, state: "token_revoked" | "unreadable", code: string): Promise<void> {
  const changed = await tx.execute(sql`
    update slack_connections set state = ${state}, last_error = ${code}, last_error_at = clock_timestamp()
    where id = ${connectionId} and state = 'active' returning id`);
  await tx.execute(sql`
    update slack_deliveries set state = 'held', last_error = ${code}, locked_at = null, locked_by = null
    where connection_id = ${connectionId} and target = 'app' and state in ('pending', 'failed')`);
  if (changed.length) {
    await tx.execute(sql`insert into audit_events (id, action, details) values (${randomUUID()}, 'slack_connection_broken', ${JSON.stringify({ state, code })}::jsonb)`);
  }
}

/** A working token again: what the connection held goes back to the queue in order; a missing channel's stay held. */
export async function releaseConnection(tx: Database, connectionId: string): Promise<void> {
  await tx.execute(sql`
    update slack_deliveries set state = 'pending', next_attempt_at = clock_timestamp()
    where connection_id = ${connectionId} and target = 'app' and state = 'held' and (last_error is null or last_error not in (${channelHold()}))`);
}

/**
 * The other direction, and the reason it exists: a reply or a press that reached Culpeo while the connection had no
 * usable token was marked `failed` rather than left `pending`, because a row that cannot be processed would
 * otherwise be re-read every turn at the head of the queue. `failed` is out of the worker's sight, so without this
 * the message a staff member typed to a customer would be lost in silence. Working credentials put it back.
 *
 * Anything else `failed` stays failed: `relay_error` and `click_error` are rows that broke on their own, and
 * replaying those on every reconnect would be a loop with a different shape.
 */
export async function releaseSlackInbound(tx: Database, connectionId: string): Promise<void> {
  await tx.execute(sql`
    update slack_inbound set state = 'pending', outcome = null, processed_at = null
    where connection_id = ${connectionId} and state = 'failed' and outcome = 'no_connection'`);
}

/**
 * Slack refused a post because the channel is gone or the app is not in it: every inbox threading there shows the
 * channel as missing, and what waits for that channel holds until Check proves a post gets through.
 */
export async function holdChannel(tx: Database, connectionId: string, channelId: string, code: string): Promise<void> {
  await tx.execute(sql`update slack_inbox_settings set channel_state = 'missing' where channel_id = ${channelId} and channel_state <> 'missing'`);
  await tx.execute(sql`
    update slack_deliveries set state = 'held', last_error = ${code}, locked_at = null, locked_by = null
    where connection_id = ${connectionId} and channel_key = ${channelId} and target = 'app' and state in ('pending', 'failed')`);
}

/** Check got a post through: the channel's held deliveries go back to the queue in order. */
export async function releaseChannel(tx: Database, connectionId: string, channelId: string): Promise<void> {
  await tx.execute(sql`update slack_inbox_settings set channel_state = 'ok' where channel_id = ${channelId}`);
  await tx.execute(sql`
    update slack_deliveries set state = 'pending', next_attempt_at = clock_timestamp()
    where connection_id = ${connectionId} and channel_key = ${channelId} and target = 'app' and state = 'held' and last_error in (${channelHold()})`);
}

/** A thread's parent is on Slack: record where, once, and the audit row that says the thread opened. */
async function recordParent(tx: Database, claimed: Claimed, ts: string, reason: string): Promise<void> {
  const mapped = await tx.execute(sql`
    update slack_threads set thread_ts = ${ts}, card_rendered_version = card_rendered_version + 1
    where conversation_id = ${claimed.conversation_id} and connection_id = ${claimed.connection_id} and thread_ts is null returning conversation_id`);
  if (mapped.length) {
    await tx.execute(sql`insert into audit_events (id, conversation_id, action, details)
      values (${randomUUID()}, ${claimed.conversation_id}, 'slack_thread_opened', ${JSON.stringify({ reason })}::jsonb)`);
  }
}

async function finish(db: Database, claimed: Claimed, worker: string, outcome: Outcome, app?: AppContext): Promise<void> {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    // Only the claim that is still ours: a lease the sweep took back belongs to whoever claims it next.
    const mine = await tx.execute(sql`select slack_ts from slack_deliveries where id = ${claimed.id} and state = 'sending' and locked_by = ${worker} for update`);
    if (!mine.length) return;
    const set = async (state: string, extra: { lastError?: string | null; nextInMs?: number; attempts?: number; sent?: boolean; ts?: string }) => {
      await tx.execute(sql`
        update slack_deliveries set state = ${state}, locked_at = null, locked_by = null,
          last_error = ${extra.lastError ?? null}, attempts = ${extra.attempts ?? claimed.attempts},
          next_attempt_at = clock_timestamp() + make_interval(secs => ${(extra.nextInMs ?? 0) / 1_000}),
          sent_at = ${extra.sent ? sql`clock_timestamp()` : sql`sent_at`},
          slack_ts = ${extra.ts ?? sql`slack_ts`}
        where id = ${claimed.id}`);
    };
    if (claimed.target === "app" && app) {
      // An echo of this very post may have arrived while the call was out (spec §5.3): Slack posted it, so an
      // uncertain send with a recorded ts is a sent one.
      const echoed = mine[0]?.slack_ts as string | null | undefined;
      const result = outcome.kind === "retry" && echoed ? ({ kind: "ok", value: { ts: echoed } } as const) : outcome;
      return finishApp(tx, claimed, result, app, set);
    }
    const test = claimed.kind === "test";
    if (outcome.kind === "sent") {
      await set("sent", { sent: true });
      // Slack took a post at this URL, so the webhook works: a retry an operator forced after a rejection proves
      // the fix as well as a new URL does, and the held deliveries go back to the queue.
      const before = await tx.execute(sql`select webhook_state from slack_inbox_settings where inbox_id = ${claimed.inbox_id} for update`);
      await tx.execute(sql`update slack_inbox_settings set webhook_state = 'ok' where inbox_id = ${claimed.inbox_id} and webhook_state is distinct from 'ok'`);
      if (before[0]?.webhook_state === "rejected") await releaseWebhook(tx, claimed.inbox_id);
    } else if (outcome.kind === "cancelled") {
      await set("cancelled", { lastError: outcome.code });
    } else if (outcome.kind === "dead" || outcome.kind === "refused") {
      await set("dead", { lastError: outcome.code });
    } else if (outcome.kind === "unreadable") {
      await set(test ? "dead" : "held", { lastError: "unreadable" });
      await holdWebhook(tx, claimed.inbox_id, "unreadable", "unreadable");
    } else if (outcome.kind === "rejected") {
      await set(test ? "dead" : "held", { lastError: outcome.code });
      await holdWebhook(tx, claimed.inbox_id, "rejected", outcome.code);
    } else if (outcome.kind === "rate_limited") {
      // Slack asked the whole channel to wait: the delivery goes back without spending an attempt.
      await tx.execute(sql`
        update slack_pacing set next_post_at = greatest(next_post_at, clock_timestamp() + make_interval(secs => ${pacingDelayMs(outcome.retryAfterMs) / 1_000}))
        where connection_key = ${claimed.connection_key} and channel_key = ${claimed.pace_key}`);
      if (test) await set("dead", { lastError: "rate_limited" });
      else await set("failed", { lastError: "rate_limited", nextInMs: outcome.retryAfterMs });
    } else if (outcome.kind === "retry") {
      const attempts = claimed.attempts + 1;
      // A send test is one probe, not a queue entry: it reports the failure rather than retrying for a day.
      if (test || claimed.old) await set("dead", { lastError: outcome.code, attempts });
      else await set("failed", { lastError: outcome.code, attempts, nextInMs: backoffMs(attempts) });
    }
    if (test) {
      const requestedBy = typeof claimed.ref.requestedBy === "string" ? claimed.ref.requestedBy : null;
      const result = outcome.kind === "sent" ? "sent" : "code" in outcome ? outcome.code : outcome.kind;
      await tx.execute(sql`insert into audit_events (id, inbox_id, actor_user_id, action, details)
        values (${randomUUID()}, ${claimed.inbox_id}, ${requestedBy}, 'slack_channel_checked', ${JSON.stringify({ target: "webhook", outcome: result })}::jsonb)`);
    }
  });
}

type Setter = (state: string, extra: { lastError?: string | null; nextInMs?: number; attempts?: number; sent?: boolean; ts?: string }) => Promise<void>;

async function finishApp(tx: Database, claimed: Claimed, outcome: Outcome, app: AppContext, set: Setter): Promise<void> {
  const connectionId = claimed.connection_id!;
  const channel = app.thread?.channel_id ?? claimed.channel_key;
  if (outcome.kind === "ok") {
    await set("sent", { sent: true, ts: outcome.value.ts });
    if (app.kind !== "card") await tx.execute(sql`update slack_connections set last_post_at = clock_timestamp() where id = ${connectionId}`);
    if (app.kind === "card") {
      await tx.execute(sql`update slack_threads set card_rendered_version = card_rendered_version + 1 where conversation_id = ${claimed.conversation_id}`);
    } else if (app.kind === "thread_open") {
      await recordParent(tx, claimed, outcome.value.ts, app.heal ? "heal" : (app.thread?.opened_reason ?? "new"));
      if (app.heal) {
        // The delivery became the parent; what it was for, and whatever came before, follows as the transcript.
        await tx.execute(sql`update slack_deliveries set kind = 'thread_open' where id = ${claimed.id}`);
        if (app.content === "full") {
          const latest = await tx.execute(sql`select id from messages where conversation_id = ${claimed.conversation_id} order by created_at desc, id desc limit 1`);
          await tx.execute(sql`
            insert into slack_deliveries (id, connection_id, inbox_id, conversation_id, target, channel_key, kind, ref, dedupe_key)
            values (${randomUUID()}, ${connectionId}, ${claimed.inbox_id}, ${claimed.conversation_id}, 'app', ${channel}, 'transcript',
              ${JSON.stringify({ throughMessageId: latest[0] ? String(latest[0].id) : null })}::jsonb, ${`transcript:heal:${claimed.id}`})
            on conflict do nothing`);
        }
      }
    }
  } else if (outcome.kind === "cancelled") {
    await set("cancelled", { lastError: outcome.code });
  } else if (outcome.kind === "dead" || outcome.kind === "refused") {
    await set("dead", { lastError: outcome.code });
  } else if (outcome.kind === "held") {
    await set("held", { lastError: outcome.code });
  } else if (outcome.kind === "unreadable") {
    await set("held", { lastError: "unreadable" });
    await holdConnection(tx, connectionId, "unreadable", "unreadable");
  } else if (outcome.kind === "token") {
    await set("held", { lastError: outcome.code });
    await holdConnection(tx, connectionId, "token_revoked", outcome.code);
  } else if (outcome.kind === "channel") {
    await set("held", { lastError: outcome.code });
    await holdChannel(tx, connectionId, channel, outcome.code);
  } else if (outcome.kind === "rate_limited") {
    await tx.execute(sql`
      update slack_pacing set next_post_at = greatest(next_post_at, clock_timestamp() + make_interval(secs => ${pacingDelayMs(outcome.retryAfterMs) / 1_000}))
      where connection_key = ${claimed.connection_key} and channel_key = ${claimed.pace_key}`);
    await set("failed", { lastError: "rate_limited", nextInMs: outcome.retryAfterMs });
  } else if (outcome.kind === "retry") {
    const attempts = claimed.attempts + 1;
    if (claimed.old) await set("dead", { lastError: outcome.code, attempts });
    // A parent that may have been posted waits for its own echo before posting again, so a thread never gets two.
    else if (app.kind === "thread_open" && outcome.code === "ambiguous") await set("failed", { lastError: "ambiguous", attempts, nextInMs: ECHO_WAIT_MS });
    else await set("failed", { lastError: outcome.code, attempts, nextInMs: backoffMs(attempts) });
  }
}

/**
 * The sweeps (spec §5.5): a claim whose worker died mid-send goes back as failed with `ambiguous` (it may have
 * posted: a webhook notice or a mirrored line is resent, so the worst case is one line twice in a staff channel; a
 * parent waits for its echo first), finished deliveries are deleted after 30 days and accepted events after 7. The
 * worker runs this on its own clock, not every turn.
 */
export async function sweepSlackDeliveries(db: Database): Promise<void> {
  await db.execute(sql`
    update slack_deliveries set state = 'failed', last_error = 'ambiguous', locked_at = null, locked_by = null,
      next_attempt_at = clock_timestamp() + make_interval(secs => ${sql`case when kind = 'thread_open' then ${ECHO_WAIT_MS / 1_000} else 0 end`})
    where state = 'sending' and locked_at < clock_timestamp() - make_interval(secs => ${LEASE_SECONDS})`);
  await db.execute(sql`
    delete from slack_deliveries
    where state in ('sent', 'cancelled', 'dead') and created_at < clock_timestamp() - make_interval(days => ${SENT_RETENTION_DAYS})`);
  await db.execute(sql`delete from slack_inbound where received_at < clock_timestamp() - make_interval(days => ${INBOUND_RETENTION_DAYS})`);
}
