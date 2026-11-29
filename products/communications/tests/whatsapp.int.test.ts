import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { getConversation, sendStaffMessage } from "@/lib/domain/staff";
import { connectWhatsApp, disconnectWhatsApp, getWhatsAppConnection } from "@/lib/whatsapp/connection";
import { graphBackend } from "@/lib/whatsapp/graph";
import { processWhatsAppInbound } from "@/lib/whatsapp/inbound";
import { processWhatsAppDeliveries } from "@/lib/whatsapp/outbox";
import { WHATSAPP_WINDOW_MS } from "@/lib/whatsapp/window";
import { GET as webhookGet, POST as webhookPost } from "@/app/api/whatsapp/webhook/route";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import {
  FAKE_ACCESS_TOKEN, FAKE_APP_SECRET, FAKE_PHONE_NUMBER_ID, FAKE_VERIFY_TOKEN,
  startFakeWhatsApp, type FakeWhatsApp,
} from "./fakes/whatsapp";

/**
 * WhatsApp end to end, against a fake Cloud API: a customer's message becoming a conversation, and an answer
 * reaching their phone.
 *
 * The first test below is the one that matters most. This webhook is reachable with no session and no same-origin
 * check, and it writes into customer conversations and triggers the agent — so a forged body that got through would
 * let anybody put words in a customer's mouth.
 */

const INBOX = "00000000-0000-4000-8000-000000000001";
const BASE_URL = "https://chat.example.test";
const WEBHOOK = `${BASE_URL}/api/whatsapp/webhook`;
const CUSTOMER = "447700900123";

let db: Database;
let close: () => Promise<void>;
let fake: FakeWhatsApp;
let admin: StaffUser;

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = BASE_URL;
  process.env.ORG_NAME = "Example team";
  process.env.COMMUNICATIONS_CONNECTORS = "slack,whatsapp"; // WhatsApp is off by default (lib/connectors.ts)
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
  fake = startFakeWhatsApp();
});
afterAll(async () => {
  await close();
});
beforeEach(async () => {
  await resetTestDatabase();
  fake.reset();
  admin = await provisionUser(db, { email: "admin@example.test", password: "admin-password-12", name: "Ana Ruiz", role: "admin" });
});

const backend = () => graphBackend(fake.fetch);

async function connect() {
  const current = await getWhatsAppConnection(db, admin);
  return connectWhatsApp(db, backend(), admin, {
    expectedRevision: current.revision,
    phoneNumberId: FAKE_PHONE_NUMBER_ID,
    accessToken: FAKE_ACCESS_TOKEN,
    appSecret: FAKE_APP_SECRET,
    verifyToken: FAKE_VERIFY_TOKEN,
    inboxId: INBOX,
  });
}

/** A signed webhook POST, as Meta sends it. */
function post(envelope: Record<string, unknown>, options: { secret?: string; signature?: string } = {}) {
  const body = JSON.stringify(envelope);
  const headers = new Headers({ "content-type": "application/json" });
  const signature = options.signature ?? fake.signature(body, options.secret);
  headers.set("x-hub-signature-256", signature);
  return webhookPost(new Request(WEBHOOK, { method: "POST", body, headers }));
}

/** Accept, process, then drain the outbox. */
async function run(envelope: Record<string, unknown>) {
  const response = await post(envelope);
  await processWhatsAppInbound(db, backend());
  await db.execute(sql`update whatsapp_deliveries set next_attempt_at = now() where state in ('pending', 'failed')`);
  await processWhatsAppDeliveries(db, backend(), { limit: 5 });
  return response;
}

async function conversations() {
  return (await db.execute(sql`
    select id, subject, preview, status, handled_by, whatsapp_window_opened_at from conversations order by created_at`)) as unknown as
    { id: string; subject: string; preview: string; status: string; handled_by: string; whatsapp_window_opened_at: Date | null }[];
}

async function messages(conversationId: string) {
  return (await db.execute(sql`
    select kind, body, author_name, source from messages where conversation_id = ${conversationId} order by created_at, id`)) as unknown as
    { kind: string; body: string; author_name: string; source: string }[];
}

async function deliveries() {
  return (await db.execute(sql`
    select kind, state, recipient, wamid, delivery_state, last_error from whatsapp_deliveries order by seq`)) as unknown as
    { kind: string; state: string; recipient: string; wamid: string | null; delivery_state: string | null; last_error: string | null }[];
}

describe("the webhook", () => {
  it("refuses a forged body, stores nothing, and notes it for Settings", async () => {
    await connect();
    const response = await post(fake.inboundText({ from: CUSTOMER, text: "let me in" }), { secret: "not-metas-app-secret" });

    expect(response.status).toBe(403);
    expect(await db.execute(sql`select 1 from whatsapp_inbound`)).toEqual([]);
    expect(await conversations()).toEqual([]);
    const connection = await db.execute(sql`select last_error from whatsapp_connections`);
    expect(connection[0]!.last_error).toBe("bad_signature");
  });

  it("refuses a missing and a malformed signature without storing anything", async () => {
    await connect();
    const body = JSON.stringify(fake.inboundText({ from: CUSTOMER, text: "hello" }));
    const bare = await webhookPost(new Request(WEBHOOK, { method: "POST", body, headers: { "content-type": "application/json" } }));
    expect(bare.status).toBe(403);
    expect((await post(fake.inboundText({ from: CUSTOMER, text: "hello" }), { signature: "sha1=whatever" })).status).toBe(403);
    expect(await db.execute(sql`select 1 from whatsapp_inbound`)).toEqual([]);
  });

  it("refuses the handshake with a wrong verify token", async () => {
    await connect();
    const url = `${WEBHOOK}?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=chal123`;
    expect((await webhookGet(new Request(url))).status).toBe(403);
  });

  it("is not there at all when nothing is connected", async () => {
    expect((await webhookGet(new Request(`${WEBHOOK}?hub.mode=subscribe&hub.verify_token=x&hub.challenge=y`))).status).toBe(404);
    expect((await post(fake.inboundText({ from: CUSTOMER, text: "hello" }))).status).toBe(404);
  });

  it("is not there when the environment does not allow the connector", async () => {
    await connect();
    process.env.COMMUNICATIONS_CONNECTORS = "slack";
    try {
      expect((await post(fake.inboundText({ from: CUSTOMER, text: "hello" }))).status).toBe(404);
      expect(await db.execute(sql`select 1 from whatsapp_inbound`)).toEqual([]);
    } finally {
      process.env.COMMUNICATIONS_CONNECTORS = "slack,whatsapp";
    }
  });
});

describe("a customer's message", () => {
  it("opens a conversation in the connected inbox, under the name they use on WhatsApp", async () => {
    await connect();
    await run(fake.inboundText({ from: CUSTOMER, text: "Is SSO included?", name: "Sam Lee" }));

    const [conversation] = await conversations();
    expect(conversation).toMatchObject({ subject: "Is SSO included?", preview: "Is SSO included?", status: "open" });
    expect(conversation!.whatsapp_window_opened_at).not.toBeNull();
    expect(await messages(conversation!.id)).toEqual([
      { kind: "incoming", body: "Is SSO included?", author_name: "Sam Lee", source: "culpeo" },
    ]);
    // The identity is the number, and it is the contact's for life.
    expect(await db.execute(sql`select channel, external_id from channel_identities`)).toEqual([
      { channel: "whatsapp", external_id: CUSTOMER },
    ]);
    // And their client shows the ticks.
    expect(fake.reads).toHaveLength(1);
  });

  it("applies Meta's retry of the same message exactly once", async () => {
    await connect();
    const envelope = fake.inboundText({ from: CUSTOMER, text: "Is SSO included?", wamid: "wamid.RETRY1" });
    for (let i = 0; i < 3; i++) expect((await run(envelope)).status).toBe(200);

    const list = await conversations();
    expect(list).toHaveLength(1);
    expect(await messages(list[0]!.id)).toHaveLength(1);
  });

  it("ignores a message for another number on the same Meta app", async () => {
    await connect();
    const envelope = JSON.parse(JSON.stringify(fake.inboundText({ from: CUSTOMER, text: "hello" }))) as Record<string, unknown>;
    const entry = (envelope.entry as Record<string, unknown>[])[0]!;
    const change = (entry.changes as Record<string, unknown>[])[0]!;
    ((change.value as Record<string, unknown>).metadata as Record<string, unknown>).phone_number_id = "99999999999";

    expect((await post(envelope)).status).toBe(200);
    expect(await db.execute(sql`select 1 from whatsapp_inbound`)).toEqual([]);
    expect(await conversations()).toEqual([]);
  });
});

describe("an answer going back", () => {
  it("sends a staff reply to the customer's number and records Meta's id", async () => {
    await connect();
    await run(fake.inboundText({ from: CUSTOMER, text: "Is SSO included?" }));
    const [conversation] = await conversations();

    const current = await getConversation(db, admin, conversation!.id);
    await sendStaffMessage(db, admin, conversation!.id, {
      body: "Yes — on the business plan.", kind: "outgoing", requestId: randomUUID(), expectedVersion: current.version,
    });
    await db.execute(sql`update whatsapp_deliveries set next_attempt_at = now()`);
    await processWhatsAppDeliveries(db, backend(), { limit: 5 });

    expect(fake.sent).toEqual([{ to: CUSTOMER, body: "Yes — on the business plan.", wamid: expect.any(String) }]);
    const [delivery] = await deliveries();
    expect(delivery).toMatchObject({ kind: "text", state: "sent", recipient: CUSTOMER, delivery_state: "sent" });
    expect(delivery!.wamid).toBeTruthy();
  });

  it("never sends an internal note to the customer's phone", async () => {
    await connect();
    await run(fake.inboundText({ from: CUSTOMER, text: "Is SSO included?" }));
    const [conversation] = await conversations();

    const current = await getConversation(db, admin, conversation!.id);
    await sendStaffMessage(db, admin, conversation!.id, {
      body: "checking with engineering", kind: "note", requestId: randomUUID(), expectedVersion: current.version,
    });
    await db.execute(sql`update whatsapp_deliveries set next_attempt_at = now()`);
    await processWhatsAppDeliveries(db, backend(), { limit: 5 });

    expect(fake.sent).toEqual([]);
    expect(await deliveries()).toEqual([]);
  });

  it("queues nothing once the 24-hour window has closed, so nothing fails hours later", async () => {
    await connect();
    await run(fake.inboundText({ from: CUSTOMER, text: "Is SSO included?" }));
    const [conversation] = await conversations();
    // The customer wrote over a day ago.
    await db.execute(sql`
      update conversations set whatsapp_window_opened_at = now() - ${`${Math.round(WHATSAPP_WINDOW_MS / 1000) + 60} seconds`}::interval
      where id = ${conversation!.id}`);

    const current = await getConversation(db, admin, conversation!.id);
    await sendStaffMessage(db, admin, conversation!.id, {
      body: "Sorry for the delay!", kind: "outgoing", requestId: randomUUID(), expectedVersion: current.version,
    });

    expect(await deliveries()).toEqual([]);
    expect(fake.sent).toEqual([]);
    // The reply is still in Culpeo: the staff member's work is not lost, it just cannot leave.
    expect((await messages(conversation!.id)).map((m) => m.body)).toContain("Sorry for the delay!");
  });

  it("retries a transient failure and keeps the message", async () => {
    await connect();
    await run(fake.inboundText({ from: CUSTOMER, text: "Is SSO included?" }));
    const [conversation] = await conversations();
    const current = await getConversation(db, admin, conversation!.id);
    await sendStaffMessage(db, admin, conversation!.id, {
      body: "Yes — on the business plan.", kind: "outgoing", requestId: randomUUID(), expectedVersion: current.version,
    });

    fake.reply("/messages", { error: { code: 131000, message: "Something went wrong" }, status: 500 });
    await db.execute(sql`update whatsapp_deliveries set next_attempt_at = now()`);
    await processWhatsAppDeliveries(db, backend(), { limit: 5 });
    expect((await deliveries())[0]).toMatchObject({ state: "failed", last_error: "meta_131000" });

    // The next pass, with Meta healthy again, sends it.
    await db.execute(sql`update whatsapp_deliveries set next_attempt_at = now()`);
    await processWhatsAppDeliveries(db, backend(), { limit: 5 });
    expect(fake.sent).toHaveLength(1);
    expect((await deliveries())[0]).toMatchObject({ state: "sent" });
  });

  it("sends the access token in the header and never in the URL", async () => {
    await connect();
    await run(fake.inboundText({ from: CUSTOMER, text: "hello" }));
    expect(fake.calls.length).toBeGreaterThan(0);
    for (const call of fake.calls) {
      expect(call.url).not.toContain(FAKE_ACCESS_TOKEN);
      expect(call.authorization).toBe(`Bearer ${FAKE_ACCESS_TOKEN}`);
    }
  });
});

describe("connecting", () => {
  it("refuses credentials Meta does not accept, and stores nothing", async () => {
    const current = await getWhatsAppConnection(db, admin);
    await expect(connectWhatsApp(db, backend(), admin, {
      expectedRevision: current.revision, phoneNumberId: FAKE_PHONE_NUMBER_ID, accessToken: "EAA-a-wrong-token-long-enough",
      appSecret: FAKE_APP_SECRET, verifyToken: FAKE_VERIFY_TOKEN, inboxId: INBOX,
    })).rejects.toMatchObject({ code: "invalid_whatsapp_connection" });
    expect(await db.execute(sql`select 1 from whatsapp_connections`)).toEqual([]);
  });

  it("refuses a member, and never shows a stored credential back", async () => {
    const member = await provisionUser(db, { email: "m@example.test", password: "member-password-12", name: "Ben", role: "member" });
    await expect(getWhatsAppConnection(db, member)).rejects.toMatchObject({ status: 403 });

    const view = await connect();
    expect(view).toMatchObject({ connected: true, phoneNumberId: FAKE_PHONE_NUMBER_ID, enabled: true });
    expect(view.accessToken).toEqual({ set: true, hint: "EAA••••" });
    expect(JSON.stringify(view)).not.toContain(FAKE_ACCESS_TOKEN);
    expect(JSON.stringify(view)).not.toContain(FAKE_APP_SECRET);
    expect(JSON.stringify(view)).not.toContain(FAKE_VERIFY_TOKEN);
  });

  it("forgets the credentials on disconnect, cancels what was queued, and keeps the conversations", async () => {
    await connect();
    await run(fake.inboundText({ from: CUSTOMER, text: "Is SSO included?" }));
    const [conversation] = await conversations();
    const current = await getConversation(db, admin, conversation!.id);
    await sendStaffMessage(db, admin, conversation!.id, {
      body: "Yes.", kind: "outgoing", requestId: randomUUID(), expectedVersion: current.version,
    });

    const view = await getWhatsAppConnection(db, admin);
    await disconnectWhatsApp(db, admin, { expectedRevision: view.revision });

    const rows = await db.execute(sql`select state, access_token_box, app_secret_box, verify_token_box from whatsapp_connections`);
    expect(rows[0]).toMatchObject({ state: "disconnected", access_token_box: null, app_secret_box: null, verify_token_box: null });
    expect((await deliveries())[0]).toMatchObject({ state: "cancelled", last_error: "disconnected" });
    // The customer's history is theirs, not plumbing: it stays.
    expect(await conversations()).toHaveLength(1);
    expect((await messages(conversation!.id)).length).toBeGreaterThan(0);
  });
});
