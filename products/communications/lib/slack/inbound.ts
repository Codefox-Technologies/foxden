import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import type { SlackBackend } from "./backend";
import { applySlackClick, type ClickInbound } from "./click";
import { liveConnection } from "./connection";
import type { SlackClickAction } from "./plan";
import { CARD_BUTTONS } from "./render";
import { openSlackSecret } from "./secrets";
import { queueRelayNotice, relayThreadEvent, type RelayResult, type ThreadInbound } from "./relay";
import { verifySlackSignature } from "./signature";

// Slack to Culpeo (spec §5.4). The routes only accept: they verify the signature over the raw body, answer Slack's
// URL challenge, check the workspace, and durably keep what can matter, all well inside Slack's three seconds; the
// worker processes it later.
//
// Three things are kept. Culpeo's own posts coming back as events (echoes), which carry the delivery's marker
// (`block_id` cf:<delivery>) and reconcile an uncertain send (slice 2); a human reply in a thread Culpeo opened,
// plus an edit or delete of one (slice 3); and a press of one of a card's buttons (slice 4). Everything else — all
// top-level channel chatter included — is answered 200 and not stored.
//
// Nothing is decided here. Acceptance only asks "could this matter?", because the answer has to come back inside
// three seconds and a database that is slow must not make Slack retry a message it already delivered.

export const MAX_SLACK_BODY_BYTES = 1024 * 1024;

type LiveConnection = NonNullable<Awaited<ReturnType<typeof liveConnection>>>;

export type SlackAnswer = { status: number; body?: string; contentType?: string; noRetry?: boolean };

export function slackResponse(result: SlackAnswer): Response {
  const headers = new Headers({ "cache-control": "no-store" });
  if (result.contentType) headers.set("content-type", result.contentType);
  // Slack retries a failed delivery three times; a request that can never succeed (a bad signature) says not to.
  if (result.noRetry) headers.set("x-slack-no-retry", "1");
  return new Response(result.body ?? null, { status: result.status, headers });
}

const TS = /^[0-9]{1,12}\.[0-9]{1,8}$/;
const CHANNEL = /^[CG][A-Z0-9]{2,30}$/;
const MARKER = /^cf:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** The raw body, or null when it is larger than Slack ever sends: the signature is over these exact bytes. */
export async function readSlackBody(request: Request): Promise<Buffer | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_SLACK_BODY_BYTES) return null;
  if (!request.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_SLACK_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

type Echo = { deliveryId: string; ts: string; channel: string; threadTs: string | null };

const SLACK_USER = /^[UW][A-Z0-9]{2,30}$/;
/** Slack caps a message at 40,000 characters; the relay's own limit is the inbox's, applied after conversion. */
const MAX_TEXT = 40_000;

/**
 * A human message in a thread, as the worker will need it. `kind` separates the three things an operator can do to
 * a message they already sent, because each has its own answer in §5.4's table.
 */
export type ThreadEvent = {
  kind: "reply" | "edit" | "delete";
  channel: string;
  /** The message's own ts — for an edit or delete, the original's, which is what identifies what was relayed. */
  ts: string;
  threadTs: string;
  slackUserId: string;
  text: string;
  hasFiles: boolean;
};

const text = (value: unknown): string => (typeof value === "string" ? value.slice(0, MAX_TEXT) : "");
const hasFiles = (event: Record<string, unknown> | undefined): boolean =>
  Array.isArray(event?.files) ? event.files.length > 0 : Boolean(event?.upload);

/**
 * A thread reply, edit or delete worth keeping, or null.
 *
 * A reply is a message whose `thread_ts` differs from its `ts`: Slack's own `message_replied` subtype is unreliable
 * over the Events API (Appendix A §2), so the two stamps are the test. Anything carrying `bot_id` is an app's, which
 * is the echo path's business and never a reply.
 */
export function threadEventOf(event: Record<string, unknown> | undefined): ThreadEvent | null {
  if (!event || event.type !== "message") return null;
  const subtype = typeof event.subtype === "string" ? event.subtype : null;

  if (subtype === "message_changed" || subtype === "message_deleted") {
    const channel = typeof event.channel === "string" && CHANNEL.test(event.channel) ? event.channel : null;
    const threadTs = typeof event.thread_ts === "string" && TS.test(event.thread_ts) ? event.thread_ts : null;
    const inner = (subtype === "message_changed" ? event.message : event.previous_message) as Record<string, unknown> | undefined;
    const ts = typeof inner?.ts === "string" && TS.test(inner.ts) ? inner.ts : null;
    const author = typeof inner?.user === "string" && SLACK_USER.test(inner.user) ? inner.user : null;
    // An app's own edit (a card update is one) is not a person editing their reply.
    if (!channel || !ts || !author || inner?.bot_id) return null;
    const parent = threadTs ?? (typeof inner?.thread_ts === "string" && TS.test(inner.thread_ts) ? inner.thread_ts : null);
    if (!parent || parent === ts) return null;
    return {
      kind: subtype === "message_changed" ? "edit" : "delete",
      channel, ts, threadTs: parent, slackUserId: author,
      text: text(inner?.text), hasFiles: hasFiles(inner),
    };
  }

  // A plain message. A subtype at all (a join notice, a file comment, a channel topic) is not a staff reply.
  if (subtype || event.bot_id) return null;
  const channel = typeof event.channel === "string" && CHANNEL.test(event.channel) ? event.channel : null;
  const ts = typeof event.ts === "string" && TS.test(event.ts) ? event.ts : null;
  const threadTs = typeof event.thread_ts === "string" && TS.test(event.thread_ts) ? event.thread_ts : null;
  const author = typeof event.user === "string" && SLACK_USER.test(event.user) ? event.user : null;
  if (!channel || !ts || !threadTs || !author || threadTs === ts) return null;
  return { kind: "reply", channel, ts, threadTs, slackUserId: author, text: text(event.text), hasFiles: hasFiles(event) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/**
 * Slack's own host for a `response_url`, and the only URL this product ever POSTs an answer to.
 *
 * The signature already proves a payload came from Slack, so a forged `response_url` should be impossible. It is
 * checked anyway because the cost of being wrong about that is this server making a request to a host an attacker
 * named, with a body of Culpeo's own words — and the check is one regular expression.
 */
const RESPONSE_URL = /^https:\/\/hooks\.slack\.com\/actions\/[A-Za-z0-9/_+=-]{8,300}$/;

/** A press of one of a card's buttons, as the worker will need it (spec §5.4's Clicks section). */
export type ClickEvent = {
  action: SlackClickAction;
  /** The card's `value`. The worker trusts it only once the clicked message maps to this same conversation. */
  conversationId: string;
  channel: string;
  /** The clicked message, and its thread's parent when it is a reply (a refusal's Assign to me, §6.7). */
  ts: string;
  threadTs: string | null;
  slackUserId: string;
  /** Null when Slack sent none, or one whose host is not Slack's: nothing else is ever answered. */
  responseUrl: string | null;
  /** Slack's stamp for this press; two presses of the same button are two of these, and a redelivery is one. */
  actionTs: string;
};

const ACTIONS = new Map(CARD_BUTTONS.filter((button) => button.action !== "open").map((button) => [button.actionId, button.action as SlackClickAction]));

/**
 * One press worth keeping, or null.
 *
 * Only the buttons this product draws are recognised. `culpeo.open` is among the ids it does not keep: a `url`
 * button still sends a payload (Appendix A §4), and opening Culpeo is the whole of what it does.
 */
export function clickOf(payload: Record<string, unknown> | undefined): ClickEvent | null {
  if (!payload || payload.type !== "block_actions") return null;
  const actions = Array.isArray(payload.actions) ? (payload.actions as Record<string, unknown>[]) : [];
  const pressed = actions.find((action) => typeof action?.action_id === "string" && ACTIONS.has(action.action_id));
  if (!pressed) return null;
  const action = ACTIONS.get(String(pressed.action_id))!;
  const message = payload.message as Record<string, unknown> | undefined;
  const container = payload.container as Record<string, unknown> | undefined;
  const value = typeof pressed.value === "string" && UUID.test(pressed.value) ? pressed.value : null;
  const channelId = (payload.channel as Record<string, unknown> | undefined)?.id ?? container?.channel_id;
  const channel = typeof channelId === "string" && CHANNEL.test(channelId) ? channelId : null;
  const stamp = message?.ts ?? container?.message_ts;
  const ts = typeof stamp === "string" && TS.test(stamp) ? stamp : null;
  const slackUserId = (payload.user as Record<string, unknown> | undefined)?.id;
  const user = typeof slackUserId === "string" && SLACK_USER.test(slackUserId) ? slackUserId : null;
  if (!value || !channel || !ts || !user) return null;
  const parent = typeof message?.thread_ts === "string" && TS.test(message.thread_ts) && message.thread_ts !== ts ? message.thread_ts : null;
  const actionTs = typeof pressed.action_ts === "string" && TS.test(pressed.action_ts) ? pressed.action_ts : ts;
  const responseUrl = typeof payload.response_url === "string" && RESPONSE_URL.test(payload.response_url) ? payload.response_url : null;
  return { action, conversationId: value, channel, ts, threadTs: parent, slackUserId: user, responseUrl, actionTs };
}

/** Culpeo's own post, by its bot and with a delivery's marker on its first block; anything else is not an echo. */
export function echoOf(event: Record<string, unknown> | undefined, botId: string): Echo | null {
  if (!event || event.type !== "message" || event.bot_id !== botId) return null;
  const blocks = Array.isArray(event.blocks) ? (event.blocks as { block_id?: unknown }[]) : [];
  const marker = typeof blocks[0]?.block_id === "string" ? MARKER.exec(blocks[0].block_id) : null;
  const ts = typeof event.ts === "string" && TS.test(event.ts) ? event.ts : null;
  const channel = typeof event.channel === "string" && CHANNEL.test(event.channel) ? event.channel : null;
  if (!marker || !ts || !channel) return null;
  const threadTs = typeof event.thread_ts === "string" && TS.test(event.thread_ts) && event.thread_ts !== ts ? event.thread_ts : null;
  return { deliveryId: marker[1]!, ts, channel, threadTs };
}

/**
 * Everything after the request has been authenticated: what to keep, and the 200 that says Culpeo has it.
 *
 * Shared by the two Request URLs and by Socket Mode (§5.7), which carries the same payloads over a socket the
 * worker opened and so has no signature to check. One accept function, so a payload cannot be treated differently
 * depending on how it arrived.
 */
async function acceptEnvelope(db: Database, connection: LiveConnection, route: "events" | "interactivity", payload: Record<string, unknown>): Promise<SlackAnswer> {
  if (route === "interactivity") return acceptClick(db, connection, payload);
  const envelope = payload;
  if (envelope?.type === "url_verification") {
    const challenge = typeof envelope.challenge === "string" && envelope.challenge.length <= 200 ? envelope.challenge : null;
    if (!challenge) return { status: 400, noRetry: true };
    await db.execute(sql`update slack_connections set url_verified_at = clock_timestamp() where id = ${connection.id}`);
    return { status: 200, body: JSON.stringify({ challenge }), contentType: "application/json" };
  }
  if (envelope?.type !== "event_callback") return { status: 200 };
  // Another workspace's event (the same app installed elsewhere) is not this connection's: acknowledged, not kept.
  if (envelope.team_id !== connection.team_id) return { status: 200 };
  // Any event at all says events reach Culpeo; Settings reads silence after posts as inbound broken (§7).
  await db.execute(sql`
    update slack_connections set last_event_at = clock_timestamp()
    where id = ${connection.id} and (last_event_at is null or last_event_at < clock_timestamp() - interval '10 seconds')`);
  const event = envelope.event as Record<string, unknown> | undefined;
  const eventId = typeof envelope.event_id === "string" && envelope.event_id.length <= 200 && envelope.event_id ? envelope.event_id : null;
  const echo = echoOf(event, connection.bot_id);
  if (echo) {
    await db.execute(sql`
      insert into slack_inbound (id, connection_id, dedupe_key, kind, body)
      values (${randomUUID()}, ${connection.id}, ${eventId ?? `echo:${echo.channel}:${echo.ts}`}, 'echo', ${JSON.stringify(echo)}::jsonb)
      on conflict (connection_id, dedupe_key) do nothing`);
    return { status: 200 };
  }
  const thread = threadEventOf(event);
  if (thread) {
    // The one question acceptance asks of the database: is this a thread Culpeo opened? Without it every reply in
    // every channel the app can see would be stored and then thrown away by the worker. The conversation id is
    // resolved here too, so the worker reads a row that already names what it is about.
    const mapped = await db.execute(sql`
      select t.conversation_id, c.inbox_id from slack_threads t
      join conversations c on c.id = t.conversation_id
      where t.connection_id = ${connection.id} and t.channel_id = ${thread.channel} and t.thread_ts = ${thread.threadTs}
      limit 1`);
    const row = mapped[0] as { conversation_id: string; inbox_id: string } | undefined;
    if (!row) return { status: 200 };
    // `kind:ts` rather than Slack's event id for the fallback: an edit and a delete of the same message are
    // different rows, and a redelivery of either is the same one.
    const dedupe = eventId ?? `${thread.kind}:${thread.channel}:${thread.ts}`;
    await db.execute(sql`
      insert into slack_inbound (id, connection_id, dedupe_key, kind, body)
      values (${randomUUID()}, ${connection.id}, ${dedupe}, ${thread.kind},
        ${JSON.stringify({ ...thread, conversationId: row.conversation_id, inboxId: row.inbox_id })}::jsonb)
      on conflict (connection_id, dedupe_key) do nothing`);
  }
  return { status: 200 };
}

/**
 * One envelope from Socket Mode (§5.7). There is no signature: the socket itself was opened with the app-level
 * token, which is what authenticates it, and the manager (lib/slack/socket.ts) acks by `envelope_id` once this
 * answers under 500. A database failure answers 503 and is not acked, so Slack sends it again.
 */
export async function acceptSlackSocketEnvelope(db: Database, input: { type: string; payload: Record<string, unknown> }): Promise<SlackAnswer> {
  const route = input.type === "interactive" ? "interactivity" : input.type === "events_api" ? "events" : null;
  // A type Culpeo asked for none of (a slash command, a shortcut): acked and dropped, like any other payload.
  if (!route) return { status: 200 };
  let connection: LiveConnection | null;
  try {
    connection = await liveConnection(db);
  } catch {
    return { status: 503 };
  }
  if (!connection) return { status: 200 };
  try {
    return await acceptEnvelope(db, connection, route, input.payload);
  } catch {
    return { status: 503 };
  }
}

/**
 * One request from Slack, to either route. A signature that fails answers 401 with `x-slack-no-retry`, and one that
 * carried Slack's headers but did not match is noted (at most once a minute) for Settings' degraded line. A database
 * failure answers 503, so Slack retries.
 */
export async function acceptSlackRequest(db: Database, input: { route: "events" | "interactivity"; rawBody: Buffer; timestamp: string | null; signature: string | null }): Promise<SlackAnswer> {
  let connection: Awaited<ReturnType<typeof liveConnection>>;
  try {
    connection = await liveConnection(db);
  } catch {
    return { status: 503 };
  }
  const secret = connection?.signing_secret_box ? openSlackSecret(connection.signing_secret_box) : null;
  if (!connection || !secret) return { status: 401, noRetry: true };
  const check = verifySlackSignature({ signingSecret: secret, timestamp: input.timestamp, signature: input.signature, rawBody: input.rawBody });
  if (check !== "ok") {
    if (check === "bad_signature") {
      await db.execute(sql`
        update slack_connections set last_error = 'bad_signature', last_error_at = clock_timestamp()
        where id = ${connection.id} and (last_error is distinct from 'bad_signature' or last_error_at < clock_timestamp() - interval '1 minute')`).catch(() => undefined);
    }
    return { status: 401, noRetry: true };
  }
  // Interactivity is form-encoded, with the payload as one JSON field (Appendix A §4); events are plain JSON.
  let payload: Record<string, unknown>;
  try {
    const raw = input.rawBody.toString("utf8");
    const field = input.route === "interactivity" ? new URLSearchParams(raw).get("payload") : raw;
    if (!field) return { status: 400, noRetry: true };
    payload = JSON.parse(field) as Record<string, unknown>;
  } catch {
    return { status: 400, noRetry: true };
  }
  try {
    return await acceptEnvelope(db, connection, input.route, payload);
  } catch {
    return { status: 503 };
  }
}

/**
 * A `block_actions` payload (spec §5.4's Clicks section).
 *
 * The press is kept, not applied: the worker reads the conversation under its lock and decides there, so a click
 * answers Slack inside three seconds whatever the conversation is doing. Two things are settled here, because both
 * are about whether this payload is ours at all: the workspace, and whether the clicked message is a card this
 * instance posted for the conversation the button names. A payload naming any other conversation is not one of our
 * cards and nothing is kept or answered — there is nobody legitimate to answer.
 */
async function acceptClick(db: Database, connection: LiveConnection, payload: Record<string, unknown>): Promise<SlackAnswer> {
  const team = (payload.team as Record<string, unknown> | undefined)?.id;
  if (team !== connection.team_id) return { status: 200 };
  const click = clickOf(payload);
  if (!click) return { status: 200 };
  // Deliberately not touching `last_event_at`: §7 reads that as proof the *Events* Request URL is verified, and a
  // click proves a different URL. Letting clicks write it would hide "replies from Slack aren't reaching Culpeo".
  const mapped = await db.execute(sql`
    select t.conversation_id, c.inbox_id from slack_threads t
    join conversations c on c.id = t.conversation_id
    where t.connection_id = ${connection.id} and t.channel_id = ${click.channel} and t.thread_ts = ${click.threadTs ?? click.ts}
    limit 1`);
  const row = mapped[0] as { conversation_id: string; inbox_id: string } | undefined;
  if (!row || row.conversation_id !== click.conversationId) return { status: 200 };
  // `action:<user>:<action_ts>` (§5.2): a redelivery of one press is one row, and two presses are two.
  await db.execute(sql`
    insert into slack_inbound (id, connection_id, dedupe_key, kind, body)
    values (${randomUUID()}, ${connection.id}, ${`action:${click.slackUserId}:${click.actionTs}`}, 'click',
      ${JSON.stringify({ ...click, inboxId: row.inbox_id })}::jsonb)
    on conflict (connection_id, dedupe_key) do nothing`);
  return { status: 200 };
}

type InboundRow = { id: string; connection_id: string; kind: string; body: Echo };
type ThreadRowIn = { id: string; connection_id: string; kind: "reply" | "edit" | "delete"; body: ThreadInbound };
type ClickRowIn = { id: string; connection_id: string; kind: "click"; body: ClickInbound };
type Processed = { state: "done" | "ignored"; outcome: string; duplicate?: { connectionId: string; channel: string; ts: string } };

/**
 * The worker's side: accepted rows, oldest first. Returns how many rows it handled.
 *
 * Echoes are processed inside the transaction that claims them (spec §5.5): everything they touch is this product's
 * own rows, and rolling back together is what keeps a delivery and its thread mapping consistent.
 *
 * A thread event is not. Relaying one calls `sendStaffMessage`, which takes the conversation lock and opens its own
 * transaction, and nesting that inside the claim would hold an inbound-row lock across a domain write. So the row is
 * claimed, released, relayed, and only then marked. That makes processing at-least-once rather than exactly-once,
 * which is safe for exactly one reason: the relay's request id is derived from the Slack message
 * (`relayRequestId`), so a second attempt lands on `sendStaffMessage`'s own idempotency and writes nothing. The
 * notice's dedupe key does the same for the line posted back into the thread.
 *
 * A click is the same shape for the same reason, and needs no request id: it carries the version it read, so a
 * second attempt either lands on an unchanged conversation and applies the same intent, or finds it changed and
 * refuses — which is what a double click does too (spec §5.4).
 */
export async function processSlackInbound(db: Database, backend: SlackBackend, options: { limit?: number } = {}): Promise<number> {
  let handled = 0;
  for (let i = 0; i < (options.limit ?? 10); i++) {
    type Claimed = { tag: "echo"; processed: Processed } | { tag: "thread"; row: ThreadRowIn } | { tag: "click"; row: ClickRowIn };
    const claimed: Claimed | null = await db.transaction(async (transaction) => {
      const tx = transaction as unknown as Database;
      const rows = await tx.execute(sql`
        select id, connection_id, kind, body from slack_inbound where state = 'pending' order by received_at, id limit 1 for update skip locked`);
      const row = rows[0] as InboundRow | undefined;
      if (!row) return null;
      if (row.kind === "click") {
        // Left pending: the domain call runs outside this transaction and the outcome is written after it.
        return { tag: "click" as const, row: row as unknown as ClickRowIn };
      }
      if (row.kind !== "echo") {
        // Left pending: the relay runs outside this transaction and writes the outcome itself.
        return { tag: "thread" as const, row: row as unknown as ThreadRowIn };
      }
      const processed = await processEcho(tx, row);
      await tx.execute(sql`update slack_inbound set state = ${processed.state}, outcome = ${processed.outcome}, processed_at = clock_timestamp() where id = ${row.id}`);
      return { tag: "echo" as const, processed };
    });
    if (!claimed) break;
    handled++;
    if (claimed.tag === "echo") {
      if (claimed.processed.duplicate) await deleteDuplicate(db, backend, claimed.processed.duplicate);
      continue;
    }
    if (claimed.tag === "click") {
      const click = claimed.row;
      let outcome: { state: string; outcome: string };
      try {
        outcome = await applySlackClick(db, backend, click);
      } catch {
        await db.execute(sql`
          update slack_inbound set state = 'failed', outcome = 'click_error', processed_at = clock_timestamp(),
            body = body - 'responseUrl' where id = ${click.id}`);
        continue;
      }
      // The `response_url` is dropped with the row's outcome: it is a short-lived capability to post in that
      // channel, and once the click is answered — or failed — there is nothing left it can be used for.
      await db.execute(sql`
        update slack_inbound set state = ${outcome.state}, outcome = ${outcome.outcome}, processed_at = clock_timestamp(),
          body = body - 'responseUrl' where id = ${click.id}`);
      continue;
    }
    const row = claimed.row;
    let result: RelayResult;
    try {
      result = await relayThreadEvent(db, backend, row);
    } catch {
      // Marked failed rather than left pending, so one unrelayable message cannot hold the queue: the sweep that
      // returns expired work to the queue is the deliveries', and a reply nobody can process is better surfaced.
      await db.execute(sql`update slack_inbound set state = 'failed', outcome = 'relay_error', processed_at = clock_timestamp() where id = ${row.id}`);
      continue;
    }
    await db.execute(sql`
      update slack_inbound set state = ${result.state}, outcome = ${result.outcome}, processed_at = clock_timestamp() where id = ${row.id}`);
    if (result.notice) await queueRelayNotice(db, result.notice);
  }
  return handled;
}

async function processEcho(tx: Database, row: InboundRow): Promise<Processed> {
  const echo = row.body;
  const found = await tx.execute(sql`
    select id, kind, state, slack_ts, conversation_id from slack_deliveries
    where id = ${echo.deliveryId}::uuid and connection_id = ${row.connection_id} and target = 'app' for update`);
  const delivery = found[0] as { id: string; kind: string; state: string; slack_ts: string | null; conversation_id: string } | undefined;
  if (!delivery) return { state: "ignored", outcome: "unknown_delivery" };
  // A top-level post with a delivery's marker is always a card: a parent, or a delivery that became one.
  const parent = delivery.kind === "thread_open" || echo.threadTs === null;
  if (delivery.state === "sent") {
    if (delivery.slack_ts === echo.ts) return { state: "done", outcome: "confirmed" };
    if (!parent) return { state: "done", outcome: "duplicate" };
    const thread = await tx.execute(sql`select thread_ts from slack_threads where conversation_id = ${delivery.conversation_id}`);
    if (thread[0]?.thread_ts === echo.ts) return { state: "done", outcome: "confirmed" };
    return { state: "done", outcome: "duplicate_parent", duplicate: { connectionId: row.connection_id, channel: echo.channel, ts: echo.ts } };
  }
  if (delivery.state === "sending") {
    await tx.execute(sql`update slack_deliveries set slack_ts = coalesce(slack_ts, ${echo.ts}) where id = ${delivery.id}`);
    return { state: "done", outcome: "recorded" };
  }
  if (delivery.state !== "failed") return { state: "ignored", outcome: "late" };
  await tx.execute(sql`
    update slack_deliveries set state = 'sent', slack_ts = ${echo.ts}, sent_at = clock_timestamp(), last_error = null,
      ${parent ? sql`kind = 'thread_open',` : sql.empty()} locked_at = null, locked_by = null
    where id = ${delivery.id}`);
  await tx.execute(sql`update slack_connections set last_post_at = clock_timestamp() where id = ${row.connection_id}`);
  if (parent) {
    const mapped = await tx.execute(sql`
      update slack_threads set thread_ts = ${echo.ts}, card_rendered_version = card_rendered_version + 1
      where conversation_id = ${delivery.conversation_id} and connection_id = ${row.connection_id} and thread_ts is null returning opened_reason`);
    if (mapped[0]) {
      await tx.execute(sql`insert into audit_events (id, conversation_id, action, details)
        values (${randomUUID()}, ${delivery.conversation_id}, 'slack_thread_opened', ${JSON.stringify({ reason: delivery.kind === "thread_open" ? mapped[0].opened_reason : "heal" })}::jsonb)`);
    }
  }
  return { state: "done", outcome: "reconciled" };
}

async function deleteDuplicate(db: Database, backend: SlackBackend, duplicate: NonNullable<Processed["duplicate"]>): Promise<void> {
  const rows = await db.execute(sql`select bot_token_box from slack_connections where id = ${duplicate.connectionId} and state = 'active'`);
  const token = rows[0]?.bot_token_box ? openSlackSecret(String(rows[0].bot_token_box)) : null;
  if (!token) return;
  // chat.delete with a bot token removes only that bot's own messages (Appendix A §8). If it fails the copy stays,
  // a card nobody updates, which is the worst case the design accepts.
  await backend.delete(token, { channel: duplicate.channel, ts: duplicate.ts });
}
