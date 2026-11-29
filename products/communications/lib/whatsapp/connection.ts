import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { StaffUser } from "@/lib/auth/types";
import { config } from "@/lib/config";
import { connectorEnabled, CONNECTOR_DISABLED_WORDS } from "@/lib/connectors";
import type { Database } from "@/lib/db/client";
import { requireLiveActor } from "@/lib/domain/access";
import { AppError } from "@/lib/errors";
import type { WhatsAppBackend, WhatsAppOutcome, WhatsAppSender } from "./backend";
import { openWhatsAppSecret, sealWhatsAppSecret, WHATSAPP_TOKEN_HINT } from "./secrets";

// The WhatsApp sender connection: one Cloud API number per instance, the operator's own Meta app, its access token,
// app secret and verify token — checked with Meta before anything is stored, and stored sealed.
//
// Shaped like `lib/slack/connection.ts` on purpose: an administrator pastes credentials, Culpeo proves they work,
// and only then are they kept. The difference is that WhatsApp needs an inbox named at connect time, because a
// number routes to exactly one inbox and an inbound message has nowhere to go without it.

export type WhatsAppConnectionState = "active" | "token_revoked" | "unreadable" | "disconnected";

export type WhatsAppConnectionView = {
  connected: boolean;
  /** Bumped on every change, so two administrators cannot overwrite each other. */
  revision: number;
  state: WhatsAppConnectionState | null;
  phoneNumberId: string | null;
  displayNumber: string | null;
  verifiedName: string | null;
  wabaId: string | null;
  inboxId: string | null;
  /** Whether the credentials are stored, never any part of them. */
  accessToken: { set: boolean; hint: string | null };
  appSecret: { set: boolean };
  verifyToken: { set: boolean };
  /** The URL and verify token an operator pastes into Meta's dashboard. */
  webhookUrl: string;
  verifiedAt: string | null;
  lastEventAt: string | null;
  lastSendAt: string | null;
  lastError: string | null;
  /** False when COMMUNICATIONS_CONNECTORS does not list whatsapp: the page says so and every write refuses. */
  enabled: boolean;
};

type Row = {
  id: string;
  state: WhatsAppConnectionState;
  phone_number_id: string;
  waba_id: string | null;
  display_number: string | null;
  verified_name: string | null;
  access_token_box: string | null;
  app_secret_box: string | null;
  verify_token_box: string | null;
  inbox_id: string | null;
  verified_at: Date | null;
  last_event_at: Date | null;
  last_send_at: Date | null;
  last_error: string | null;
};

/** The connection this instance is using, or null. Read by the webhook route on every request. */
export async function liveWhatsAppConnection(db: Database): Promise<Row | null> {
  const rows = await db.execute(sql`
    select id, state, phone_number_id, waba_id, display_number, verified_name, access_token_box, app_secret_box,
      verify_token_box, inbox_id, verified_at, last_event_at, last_send_at, last_error
    from whatsapp_connections where state <> 'disconnected' limit 1`);
  return (rows[0] as Row | undefined) ?? null;
}

/** The webhook address an operator gives Meta. Derived from BASE_URL, never from a request's Host. */
export function whatsAppWebhookUrl(): string {
  return `${config().BASE_URL.replace(/\/+$/, "")}/api/whatsapp/webhook`;
}

function invalid(message: string): AppError {
  return new AppError("invalid_whatsapp_connection", 400, message);
}

/** Exported for `lib/whatsapp/outbox.ts`'s operator actions: one role check for the whole connector, not two. */
export async function requireWhatsAppAdmin(db: Database, actor: StaffUser) {
  const live = await requireLiveActor(db, actor);
  if (live.role !== "admin") throw new AppError("auth.forbidden", 403, "Only managers can change WhatsApp.");
  return live;
}

/** Who did what to the connection. Shaped like `lib/slack/connection.ts`'s: the ids and the state, never a value. */
async function audit(db: Database, actorId: string, action: string, details: Record<string, unknown>): Promise<void> {
  await db.execute(sql`
    insert into audit_events (id, actor_user_id, action, details)
    values (${randomUUID()}, ${actorId}, ${action}, ${JSON.stringify(details)}::jsonb)`);
}

/** Refused before anything is read or written when the environment does not allow this connector. */
function requireEnabled(): void {
  if (!connectorEnabled("whatsapp")) throw new AppError("connector_disabled", 409, CONNECTOR_DISABLED_WORDS.whatsapp);
}

async function revisionOf(db: Database): Promise<number> {
  const rows = await db.execute(sql`select count(*)::int as n from whatsapp_connections`);
  return Number(rows[0]?.n ?? 0);
}

async function view(db: Database): Promise<WhatsAppConnectionView> {
  const row = await liveWhatsAppConnection(db);
  const revision = await revisionOf(db);
  const base = {
    revision,
    webhookUrl: whatsAppWebhookUrl(),
    enabled: connectorEnabled("whatsapp"),
  };
  if (!row) {
    return {
      ...base, connected: false, state: null, phoneNumberId: null, displayNumber: null, verifiedName: null,
      wabaId: null, inboxId: null, accessToken: { set: false, hint: null }, appSecret: { set: false },
      verifyToken: { set: false }, verifiedAt: null, lastEventAt: null, lastSendAt: null, lastError: null,
    };
  }
  return {
    ...base,
    connected: row.state === "active",
    state: row.state,
    phoneNumberId: row.phone_number_id,
    displayNumber: row.display_number,
    verifiedName: row.verified_name,
    wabaId: row.waba_id,
    inboxId: row.inbox_id,
    accessToken: { set: Boolean(row.access_token_box), hint: row.access_token_box ? WHATSAPP_TOKEN_HINT : null },
    appSecret: { set: Boolean(row.app_secret_box) },
    verifyToken: { set: Boolean(row.verify_token_box) },
    verifiedAt: row.verified_at ? new Date(row.verified_at).toISOString() : null,
    lastEventAt: row.last_event_at ? new Date(row.last_event_at).toISOString() : null,
    lastSendAt: row.last_send_at ? new Date(row.last_send_at).toISOString() : null,
    lastError: row.last_error,
  };
}

export async function getWhatsAppConnection(db: Database, actor: StaffUser): Promise<WhatsAppConnectionView> {
  await requireWhatsAppAdmin(db, actor);
  return view(db);
}

export type WhatsAppConnectionInput = {
  expectedRevision: number;
  phoneNumberId: string;
  accessToken: string;
  /** Meta's app secret, which signs every webhook. Without it no inbound message can be trusted. */
  appSecret: string;
  /** The token the operator types into Meta's dashboard, echoed back on the subscription handshake. */
  verifyToken: string;
  /** Which inbox a message to this number lands in. */
  inboxId: string;
};

const PHONE_ID = /^[0-9]{5,32}$/;

function senderRefusal(outcome: Exclude<WhatsAppOutcome<WhatsAppSender>, { kind: "ok" }>): AppError {
  if (outcome.kind === "token") {
    return invalid("Meta didn't accept this access token. Copy a permanent System User token with whatsapp_business_messaging, and check the phone number id belongs to it.");
  }
  if (outcome.kind === "rate_limited") return invalid("Meta is rate-limiting this app. Wait a minute and try again.");
  if (outcome.kind === "retry") return invalid("Culpeo couldn't reach Meta to check these credentials. Try again in a moment.");
  return invalid("Meta refused this phone number id. Check it is the Phone Number ID from WhatsApp → API Setup, not the display number.");
}

/**
 * Store a connection, after proving the credentials work.
 *
 * Nothing is written until Meta has answered for this exact token and number: a stored credential that has never
 * been checked is how an operator ends up with a connected-looking page and no messages. The app secret and verify
 * token cannot be checked here — Meta only exercises them on its own webhook call — so the page tells the operator
 * that the handshake is the proof, and `verified_at` stays null until it happens.
 */
export async function connectWhatsApp(
  db: Database,
  backend: WhatsAppBackend,
  actor: StaffUser,
  input: WhatsAppConnectionInput,
): Promise<WhatsAppConnectionView> {
  requireEnabled();
  const live = await requireWhatsAppAdmin(db, actor);

  const phoneNumberId = input.phoneNumberId.trim();
  const accessToken = input.accessToken.trim();
  const appSecret = input.appSecret.trim();
  const verifyToken = input.verifyToken.trim();
  if (!PHONE_ID.test(phoneNumberId)) throw invalid("The Phone Number ID is the numeric id from WhatsApp → API Setup.");
  if (accessToken.length < 20) throw invalid("Paste the access token from your Meta app (it is long).");
  if (appSecret.length < 16) throw invalid("Paste the App Secret from Meta → Settings → Basic. It verifies that a webhook really came from Meta.");
  if (verifyToken.length < 8) throw invalid("Choose a verify token of at least 8 characters. You will paste the same value into Meta's webhook setup.");

  const inboxes = await db.execute(sql`select id from inboxes where id = ${input.inboxId} limit 1`);
  if (!inboxes[0]) throw invalid("Choose which inbox messages to this number should land in.");

  const current = await revisionOf(db);
  if (current !== input.expectedRevision) {
    throw new AppError("whatsapp_connection_changed", 409, "The WhatsApp settings changed. Reload and try again.");
  }

  const sender = await backend.sender(accessToken, phoneNumberId);
  if (sender.kind !== "ok") throw senderRefusal(sender);

  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    // One live row: an existing connection is replaced rather than left beside the new one.
    await tx.execute(sql`
      update whatsapp_connections set state = 'disconnected', disconnected_at = now(),
        access_token_box = null, app_secret_box = null, verify_token_box = null
      where state <> 'disconnected'`);
    await tx.execute(sql`
      insert into whatsapp_connections (id, phone_number_id, waba_id, display_number, verified_name,
        access_token_box, app_secret_box, verify_token_box, inbox_id, connected_by)
      values (${randomUUID()}, ${phoneNumberId}, null, ${sender.value.displayNumber}, ${sender.value.verifiedName},
        ${sealWhatsAppSecret(accessToken)}, ${sealWhatsAppSecret(appSecret)}, ${sealWhatsAppSecret(verifyToken)},
        ${input.inboxId}, ${live.id})`);
  });
  return view(db);
}

/**
 * Point the connected number at a different inbox.
 *
 * The only part of a connection that is ordinary configuration rather than a credential, which is why it is the one
 * thing a tool may change (`lib/mcp/whatsapp-tools.ts`). Conversations already in the old inbox stay there — moving
 * a customer's history between inboxes is a different decision, and not one this makes silently. The next message
 * from that customer opens a conversation in the new inbox, because `applyMessage` reads the connection's inbox and
 * their identity is scoped to one.
 *
 * `expectedRevision` is the connection's, which counts rows rather than edits: it catches the case that matters —
 * the number was replaced since the caller read it — and not two inbox changes racing each other, which land in
 * either order with the same outcome.
 */
export async function setWhatsAppInbox(
  db: Database,
  actor: StaffUser,
  input: { expectedRevision: number; inboxId: string },
): Promise<WhatsAppConnectionView> {
  requireEnabled();
  const live = await requireWhatsAppAdmin(db, actor);
  const current = await revisionOf(db);
  if (current !== input.expectedRevision) {
    throw new AppError("whatsapp_connection_changed", 409, "The WhatsApp settings changed. Reload and try again.");
  }
  const inboxes = await db.execute(sql`select id from inboxes where id = ${input.inboxId} limit 1`);
  if (!inboxes[0]) throw invalid("Choose which inbox messages to this number should land in.");

  const updated = await db.execute(sql`
    update whatsapp_connections set inbox_id = ${input.inboxId}
    where state <> 'disconnected' returning id, inbox_id`);
  if (!updated[0]) throw new AppError("whatsapp_not_connected", 409, "No WhatsApp number is connected, so there is nothing to route.");
  await audit(db, live.id, "whatsapp_inbox_changed", { connectionId: updated[0].id, inboxId: input.inboxId });
  return view(db);
}

/**
 * Forget the credentials and stop accepting webhooks.
 *
 * Queued outbound messages are cancelled: the number they would go from is gone. Conversations and their messages
 * are kept — they are the customer's history, not Slack-style plumbing — and a later reconnection continues them.
 */
export async function disconnectWhatsApp(db: Database, actor: StaffUser, input: { expectedRevision: number }): Promise<WhatsAppConnectionView> {
  const live = await requireWhatsAppAdmin(db, actor);
  const current = await revisionOf(db);
  if (current !== input.expectedRevision) {
    throw new AppError("whatsapp_connection_changed", 409, "The WhatsApp settings changed. Reload and try again.");
  }
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const row = await liveWhatsAppConnection(tx);
    if (!row) return;
    // Audited from here on, now that a tool can disconnect: "the number went away" has to name somebody.
    await audit(tx, live.id, "whatsapp_disconnected", { connectionId: row.id, phoneNumberId: row.phone_number_id });
    await tx.execute(sql`
      update whatsapp_deliveries set state = 'cancelled', last_error = 'disconnected'
      where connection_id = ${row.id} and state in ('pending', 'failed', 'held')`);
    await tx.execute(sql`
      update whatsapp_connections set state = 'disconnected', disconnected_at = now(),
        access_token_box = null, app_secret_box = null, verify_token_box = null
      where id = ${row.id}`);
  });
  return view(db);
}

/** The access token for sending, or null when there is none this server can open. */
export function whatsAppToken(row: Pick<Row, "access_token_box">): string | null {
  return row.access_token_box ? openWhatsAppSecret(row.access_token_box) : null;
}

/** Record that the token no longer works, so Settings says so and the outbox holds instead of hammering Meta. */
export async function holdWhatsAppConnection(db: Database, connectionId: string, code: string): Promise<void> {
  await db.execute(sql`
    update whatsapp_connections set state = 'token_revoked', last_error = ${code}, last_error_at = now()
    where id = ${connectionId} and state = 'active'`);
  await db.execute(sql`
    update whatsapp_deliveries set state = 'held', last_error = ${code}
    where connection_id = ${connectionId} and state in ('pending', 'failed')`);
}
