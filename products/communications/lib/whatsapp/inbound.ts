import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { appendIncomingMessage } from "@/lib/domain/incoming";
import { autoActive } from "@/lib/ai/policy";
import type { WhatsAppBackend } from "./backend";
import { liveWhatsAppConnection, whatsAppToken } from "./connection";
import { readWhatsAppPayload, unsupportedMessageBody, whatsAppDedupeKey, type WhatsAppMessage, type WhatsAppStatus } from "./payload";
import { openWhatsAppSecret } from "./secrets";
import { verifyWhatsAppSignature, whatsAppVerification } from "./signature";

// Meta to Culpeo.
//
// The route only accepts: it proves the body came from Meta, keeps what can matter, and answers 200 well inside
// Meta's timeout; the worker does the rest. Same division as Slack's (`lib/slack/inbound.ts`) and for the same
// reason — a database that is slow must not make Meta retry a message it already delivered.
//
// Meta retries an unacknowledged delivery for up to several days, so **every answer that is not 200 is a promise to
// be asked again**. That makes 200-with-nothing-stored the right answer for anything this product does not handle,
// and a non-200 the right answer only when a retry could actually succeed.

export const MAX_WHATSAPP_BODY_BYTES = 512 * 1024;

export type WhatsAppAnswer = { status: number; body?: string; contentType?: string };

export function whatsAppResponse(answer: WhatsAppAnswer): Response {
  const headers = new Headers({ "cache-control": "no-store" });
  if (answer.contentType) headers.set("content-type", answer.contentType);
  return new Response(answer.body ?? null, { status: answer.status, headers });
}

/** The raw body, or null when it is larger than Meta ever sends: the signature is over these exact bytes. */
export async function readWhatsAppBody(request: Request): Promise<Buffer | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_WHATSAPP_BODY_BYTES) return null;
  if (!request.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_WHATSAPP_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/**
 * Meta's subscription handshake (GET).
 *
 * 404 when nothing is connected, so an instance with no WhatsApp does not advertise the endpoint; 403 on a wrong
 * token, which is what Meta's dashboard shows the operator.
 */
export async function verifyWhatsAppSubscription(db: Database, params: URLSearchParams): Promise<WhatsAppAnswer> {
  const connection = await liveWhatsAppConnection(db);
  const verifyToken = connection?.verify_token_box ? openWhatsAppSecret(connection.verify_token_box) : null;
  if (!connection || !verifyToken) return { status: 404 };
  const result = whatsAppVerification(params, verifyToken);
  if (!result.ok) return { status: 403 };
  await db.execute(sql`update whatsapp_connections set verified_at = now() where id = ${connection.id}`);
  return { status: 200, body: result.challenge, contentType: "text/plain; charset=utf-8" };
}

/**
 * One webhook POST.
 *
 * A bad signature is 403 and nothing else: it is noted on the connection (at most once a minute) so Settings can
 * say the app secret looks wrong, but it is never stored and never retried into.
 */
export async function acceptWhatsAppWebhook(
  db: Database,
  input: { rawBody: Buffer | null; signature: string | null },
): Promise<WhatsAppAnswer> {
  if (!input.rawBody) return { status: 413 };
  let connection: Awaited<ReturnType<typeof liveWhatsAppConnection>>;
  try {
    connection = await liveWhatsAppConnection(db);
  } catch {
    // Meta will ask again, which is what we want: this is the one failure a retry can fix.
    return { status: 503 };
  }
  const appSecret = connection?.app_secret_box ? openWhatsAppSecret(connection.app_secret_box) : null;
  if (!connection || !appSecret) return { status: 404 };

  const check = verifyWhatsAppSignature({ appSecret, signature: input.signature, rawBody: input.rawBody });
  if (check !== "ok") {
    if (check === "bad_signature") {
      await db.execute(sql`
        update whatsapp_connections set last_error = 'bad_signature', last_error_at = now()
        where id = ${connection.id} and (last_error is distinct from 'bad_signature' or last_error_at < now() - interval '1 minute')`)
        .catch(() => undefined);
    }
    return { status: 403 };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawBody.toString("utf8"));
  } catch {
    // Malformed JSON under a valid signature is not something a retry fixes.
    return { status: 200 };
  }

  const events = readWhatsAppPayload(parsed);
  try {
    await db.execute(sql`
      update whatsapp_connections set last_event_at = now()
      where id = ${connection.id} and (last_event_at is null or last_event_at < now() - interval '10 seconds')`);
    for (const event of events) {
      // Another number on the same Meta app is not this connection's: acknowledged, not kept.
      if (event.kind === "message" && event.message.phoneNumberId !== connection.phone_number_id) continue;
      await db.execute(sql`
        insert into whatsapp_inbound (id, connection_id, dedupe_key, kind, body)
        values (${randomUUID()}, ${connection.id}, ${whatsAppDedupeKey(event)},
          ${event.kind === "message" ? "message" : "status"}, ${JSON.stringify(event.kind === "message" ? event.message : event.status)}::jsonb)
        on conflict (connection_id, dedupe_key) do nothing`);
    }
    return { status: 200 };
  } catch {
    return { status: 503 };
  }
}

type InboundRow = { id: string; connection_id: string; kind: "message" | "status"; body: WhatsAppMessage | WhatsAppStatus };

/**
 * The worker's side. One row per transaction, oldest first.
 *
 * A read receipt is sent afterwards, outside the transaction and best-effort: a customer seeing no ticks is a small
 * blemish, where a failed receipt rolling back a stored message would lose their words.
 */
export async function processWhatsAppInbound(
  db: Database,
  backend: WhatsAppBackend,
  options: { limit?: number } = {},
): Promise<number> {
  let handled = 0;
  for (let i = 0; i < (options.limit ?? 10); i++) {
    const claimed = await db.transaction(async (transaction) => {
      const tx = transaction as unknown as Database;
      const rows = await tx.execute(sql`
        select id, connection_id, kind, body from whatsapp_inbound
        where state = 'pending' order by received_at, id limit 1 for update skip locked`);
      const row = rows[0] as InboundRow | undefined;
      if (!row) return null;
      const result = row.kind === "status"
        ? await applyStatus(tx, row.body as WhatsAppStatus)
        : await applyMessage(tx, row.connection_id, row.body as WhatsAppMessage);
      await tx.execute(sql`
        update whatsapp_inbound set state = ${result.state}, outcome = ${result.outcome}, processed_at = now()
        where id = ${row.id}`);
      return { row, result };
    });
    if (!claimed) break;
    handled++;
    if (claimed.result.markRead) {
      const connection = await liveWhatsAppConnection(db);
      const token = connection ? whatsAppToken(connection) : null;
      if (connection && token) {
        await backend.markRead(token, { phoneNumberId: connection.phone_number_id, wamid: claimed.result.markRead }).catch(() => undefined);
      }
    }
  }
  return handled;
}

type Applied = { state: "done" | "ignored"; outcome: string; markRead?: string };

/**
 * A delivery report. Only the delivery's own state moves — a report says what Meta did with a message this product
 * already sent, and nothing about it concerns the conversation.
 *
 * Reports arrive out of order (a `read` can land before its `delivered`), so the state only ever moves forward.
 */
async function applyStatus(tx: Database, status: WhatsAppStatus): Promise<Applied> {
  const RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };
  const updated = await tx.execute(sql`
    update whatsapp_deliveries set delivery_state = ${status.state},
      last_error = ${status.state === "failed" ? `meta_${status.errorCode ?? 0}` : sql`last_error`}
    where wamid = ${status.wamid}
      and (delivery_state is null or ${RANK[status.state] ?? 0} > case delivery_state
        when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 when 'failed' then 4 else 0 end)
    returning id`);
  return updated[0] ? { state: "done", outcome: status.state } : { state: "ignored", outcome: "stale_or_unknown" };
}

/**
 * A customer's message: find who they are, find or open their conversation, and append it.
 *
 * The phone number is the identity and it is permanent, so an existing `channel_identities` row is the whole of
 * "we have met this person before" — there is no session to resume and nothing to expire.
 */
async function applyMessage(tx: Database, connectionId: string, message: WhatsAppMessage): Promise<Applied> {
  const connections = await tx.execute(sql`select inbox_id from whatsapp_connections where id = ${connectionId}`);
  const inboxId = connections[0]?.inbox_id as string | null | undefined;
  // A number with no inbox has nowhere to put the message. Not an error to retry: an administrator has to choose.
  if (!inboxId) return { state: "ignored", outcome: "no_inbox" };

  // Lock order is inbox then conversation, matching the visitor path and `lockAiConversation`: the agent run this
  // may enqueue references the inbox, and taking them the other way round would deadlock with a staff request.
  await tx.execute(sql`select id from inboxes where id = ${inboxId} for update`);

  const name = message.profileName?.trim() || message.from;
  const identities = await tx.execute(sql`
    select ci.id, ci.contact_id from channel_identities ci
    where ci.inbox_id = ${inboxId} and ci.channel = 'whatsapp' and ci.external_id = ${message.from} limit 1`);
  let contactId = identities[0]?.contact_id as string | undefined;
  if (!contactId) {
    contactId = randomUUID();
    await tx.execute(sql`insert into contacts (id, name, email, email_verified) values (${contactId}, ${name}, null, false)`);
    await tx.execute(sql`
      insert into channel_identities (id, inbox_id, contact_id, channel, external_id)
      values (${randomUUID()}, ${inboxId}, ${contactId}, 'whatsapp', ${message.from})`);
  } else if (message.profileName?.trim()) {
    // People rename themselves in WhatsApp; the inbox should show what they call themselves now.
    await tx.execute(sql`update contacts set name = ${name} where id = ${contactId} and name <> ${name}`);
  }

  // Their open conversation, or a new one. "Open" is anything not resolved: a resolved one is reopened by the
  // append below, exactly as the web widget's is, so a customer writing again continues their own history.
  const existing = await tx.execute(sql`
    select id from conversations where inbox_id = ${inboxId} and contact_id = ${contactId}
    order by updated_at desc, id desc limit 1 for update`);
  let conversationId = existing[0]?.id as string | undefined;
  let isNew = false;
  let reopened = false;
  const body = message.text?.trim() || unsupportedMessageBody(message.type);

  if (!conversationId) {
    isNew = true;
    conversationId = randomUUID();
    const { active } = await autoActive(tx, inboxId);
    await tx.execute(sql`
      insert into conversations (id, inbox_id, contact_id, subject, preview, waiting_since, handled_by)
      values (${conversationId}, ${inboxId}, ${contactId}, ${body.slice(0, 120)}, ${body}, now(), ${active ? "agent" : "people"})`);
  } else {
    const status = await tx.execute(sql`select status from conversations where id = ${conversationId}`);
    reopened = status[0]?.status === "resolved";
  }

  // Meta's retry is free because the dedupe key already refused a second row; this is the second line of defence,
  // for the case where the same wamid somehow reaches two connections.
  const already = await tx.execute(sql`
    select 1 from whatsapp_inbound where dedupe_key = ${message.wamid} and state = 'done' limit 1`);
  if (already[0]) return { state: "ignored", outcome: "already_applied" };

  // The customer-service window opens at THEIR message, which is what Meta measures, not at ours.
  //
  // `greatest`, not an assignment: messages do not always arrive in the order they were sent. Meta retries an
  // unacknowledged delivery, so an older message can be processed after a newer one, and a plain assignment would
  // move the window BACKWARD — closing it early and refusing replies the customer is still owed. The window is the
  // latest thing they said, whenever we happened to hear it.
  await tx.execute(sql`
    update conversations
    set whatsapp_window_opened_at = greatest(coalesce(whatsapp_window_opened_at, to_timestamp(0)), to_timestamp(${message.timestamp}))
    where id = ${conversationId}`);

  await appendIncomingMessage(tx, {
    conversationId,
    body,
    authorName: name,
    // No session: the phone number is the identity, and `messages.visitor_session_id` is nullable for exactly this.
    visitorSessionId: null,
    requestId: whatsAppRequestId(message.wamid),
    isNew,
    reopened,
  });
  return { state: "done", outcome: isNew ? "opened" : reopened ? "reopened" : "appended", markRead: message.wamid };
}

/** Meta's message id as a UUID, so `messages.request_id` carries it and a redelivery cannot write twice. */
export function whatsAppRequestId(wamid: string): string {
  const hash = createHash("sha1").update(`whatsapp:${wamid}`).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
