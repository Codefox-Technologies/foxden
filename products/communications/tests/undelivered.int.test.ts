import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { getConversation, sendStaffMessage } from "@/lib/domain/staff";
import { processReplyEmails } from "@/lib/email/reply-notifications";
import type { SlackBackend } from "@/lib/slack/backend";
import { processSlackInbound } from "@/lib/slack/inbound";
import { sealSlackSecret } from "@/lib/slack/secrets";
import type { WhatsAppBackend } from "@/lib/whatsapp/backend";
import { connectWhatsApp, disconnectWhatsApp } from "@/lib/whatsapp/connection";
import { processWhatsAppInbound } from "@/lib/whatsapp/inbound";
import { processWhatsAppDeliveries, sweepWhatsAppDeliveries } from "@/lib/whatsapp/outbox";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/**
 * A reply that does not reach the customer. What must hold, whatever the channel: it is refused before it is written
 * where that can be known, tried again where that can help, and otherwise the conversation says so and waits for somebody.
 */
const GENERAL = "00000000-0000-4000-8000-000000000001";
const PHONE = "27820000001";
let db: Database;
let close: () => Promise<void>;
let ada: StaffUser;
let conversation: string;

beforeAll(async () => {
  Object.assign(process.env, {
    APP_SECRET: "a-communications-test-secret-long-enough", DATABASE_URL: TEST_DATABASE_URL, BASE_URL: "https://chat.example.test", ORG_NAME: "Example team",
    COMMUNICATIONS_CONNECTORS: "whatsapp,slack",
  });
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
afterAll(async () => close());
beforeEach(async () => {
  await resetTestDatabase();
  ada = await provisionUser(db, { email: "ada@example.test", password: "manager-password-12", name: "Ada", role: "admin" });
  const contact = randomUUID();
  conversation = randomUUID();
  await db.execute(sql`insert into contacts (id, name, email) values (${contact}, 'Priya', 'priya@example.test')`);
  await db.execute(sql`
    insert into conversations (id, inbox_id, contact_id, subject, preview, waiting_since, handled_by, whatsapp_window_opened_at)
    values (${conversation}, ${GENERAL}, ${contact}, 'Order', 'Where is it?', now(), 'people', now())`);
  await db.execute(sql`insert into channel_identities (id, inbox_id, contact_id, channel, external_id) values (${randomUUID()}, ${GENERAL}, ${contact}, 'whatsapp', ${PHONE})`);
});

const read = () => getConversation(db, ada, conversation);
const reply = async (body: string) => sendStaffMessage(db, ada, conversation, { body, kind: "outgoing", requestId: randomUUID(), expectedVersion: (await read()).version });
const notes = async () => (await read()).messages.filter((m) => m.kind === "note").map((m) => m.body);
const deliveries = async () => (await db.execute(sql`select state, last_error from whatsapp_deliveries order by seq`)).map((r) => ({ ...r }));

describe("WhatsApp", () => {
  let answer: Awaited<ReturnType<WhatsAppBackend["sendText"]>>;
  const backend = {
    sender: async (_: string, phoneNumberId: string) => ({ kind: "ok", value: { phoneNumberId, displayNumber: "+27 82 000 0000", verifiedName: "Example" } }),
    sendText: async () => answer,
    markRead: async () => ({ kind: "ok", value: true }),
  } as unknown as WhatsAppBackend;
  const connect = async (phoneNumberId = "1234567890") => {
    const [{ n }] = (await db.execute(sql`select count(*)::int as n from whatsapp_connections`)) as unknown as [{ n: number }];
    await connectWhatsApp(db, backend, ada, {
      expectedRevision: n, phoneNumberId, accessToken: "token-0123456789abcdef-0123456789", appSecret: "app-secret-0123456789abcdef", verifyToken: "verify-0123456789abcdef", inboxId: GENERAL,
    });
  };
  beforeEach(async () => {
    answer = { kind: "ok", value: { wamid: "wamid.1" } };
    await connect();
  });

  it("refuses a reply after the customer's 24 hours, and one with no number connected, and writes nothing", async () => {
    await db.execute(sql`update conversations set whatsapp_window_opened_at = now() - interval '2 days' where id = ${conversation}`);
    await expect(reply("Tomorrow")).rejects.toMatchObject({ code: "whatsapp_window_closed", status: 409 });
    await db.execute(sql`update conversations set whatsapp_window_opened_at = now() where id = ${conversation}`);
    await db.execute(sql`update whatsapp_connections set state = 'token_revoked'`);
    await expect(reply("Tomorrow")).rejects.toMatchObject({ code: "whatsapp_not_connected" });
    expect((await read()).messages).toEqual([]);
    expect((await read()).waitingSince).not.toBeNull();
    // A note is the team's own and always goes in.
    await sendStaffMessage(db, ada, conversation, { body: "Call her", kind: "note", requestId: randomUUID(), expectedVersion: (await read()).version });
    expect(await notes()).toEqual(["Call her"]);
  });

  it("says so, and waits again, when Meta refuses it or reports later that it failed", async () => {
    answer = { kind: "undeliverable", code: "meta_131026" };
    await reply("On its way");
    expect((await read()).waitingSince).toBeNull();
    await processWhatsAppDeliveries(db, backend, { limit: 1 });
    expect(await deliveries()).toEqual([{ state: "dead", last_error: "meta_131026" }]);
    expect(await notes()).toEqual([expect.stringContaining("did not reach them on WhatsApp")]);
    expect((await read()).waitingSince).not.toBeNull();

    answer = { kind: "ok", value: { wamid: "wamid.2" } };
    await reply("Again");
    await processWhatsAppDeliveries(db, backend, { limit: 1 });
    expect(await notes()).toHaveLength(1);
    const [connection] = await db.execute(sql`select id from whatsapp_connections`);
    for (const at of [1, 2]) {
      await db.execute(sql`
        insert into whatsapp_inbound (id, connection_id, dedupe_key, kind, body) values (${randomUUID()}, ${connection!.id}, ${`status:wamid.2:failed:${at}`}, 'status',
          ${JSON.stringify({ wamid: "wamid.2", state: "failed", errorCode: 131049 })}::jsonb)`);
    }
    await processWhatsAppInbound(db, backend);
    // Reported twice, said once.
    expect(await notes()).toHaveLength(2);
  });

  it("sends what waited for a new token once one is pasted, and gives up on it aloud a day on or on another number", async () => {
    answer = { kind: "token", code: "meta_190" };
    await reply("On its way");
    await processWhatsAppDeliveries(db, backend, { limit: 1 });
    expect(await deliveries()).toMatchObject([{ state: "held" }]);
    await connect();
    answer = { kind: "ok", value: { wamid: "wamid.3" } };
    await processWhatsAppDeliveries(db, backend, { limit: 1 });
    expect(await deliveries()).toMatchObject([{ state: "sent" }]);
    expect(await notes()).toEqual([]);

    answer = { kind: "token", code: "meta_190" };
    await reply("Second");
    await processWhatsAppDeliveries(db, backend, { limit: 1 });
    await db.execute(sql`update whatsapp_deliveries set created_at = now() - interval '25 hours' where state = 'held'`);
    await sweepWhatsAppDeliveries(db);
    expect(await notes()).toHaveLength(1);

    await connect();
    await reply("Third");
    await connect("9999999999");
    expect(await notes()).toHaveLength(2);
    expect((await deliveries()).at(-1)).toEqual({ state: "cancelled", last_error: "not_connected" });
  });

  it("says so when the number is disconnected with a reply waiting", async () => {
    await reply("On its way");
    await disconnectWhatsApp(db, ada, { expectedRevision: 1 });
    expect(await notes()).toEqual([expect.stringContaining("not connected")]);
  });
});

describe("the email that says there is a reply in the chat", () => {
  beforeEach(async () => {
    await db.execute(sql`delete from channel_identities`);
    await db.execute(sql`update contacts set email_notifications = true`);
    await reply("Here you are");
    await db.execute(sql`update messages set created_at = created_at - interval '2 minutes'`);
  });
  const cooled = () => db.execute(sql`update conversations set email_notified_at = email_notified_at - interval '6 minutes'`);

  it("goes again after an outage, once", async () => {
    const sent: string[] = [];
    let down = true;
    const send = async (m: { to: string }) => {
      if (down) throw new Error("email_rejected_500");
      sent.push(m.to);
    };
    expect(await processReplyEmails(db, send)).toBe(0);
    // Not before the pause between two emails is over.
    expect(await processReplyEmails(db, send)).toBe(0);
    down = false;
    expect(await processReplyEmails(db, send)).toBe(0);
    await cooled();
    expect(await processReplyEmails(db, send)).toBe(1);
    await cooled();
    expect(await processReplyEmails(db, send)).toBe(0);
    expect(sent).toEqual(["priya@example.test"]);
    expect(await notes()).toEqual([]);
  });

  it("is given up on aloud when the address is refused, or a day on", async () => {
    await processReplyEmails(db, async () => { throw new Error("email_rejected_422"); });
    expect(await notes()).toHaveLength(1);
    await cooled();
    expect(await processReplyEmails(db, async () => undefined)).toBe(0);

    await reply("One more thing");
    await db.execute(sql`update messages set created_at = now() - interval '25 hours' where body = 'One more thing'`);
    await db.execute(sql`update conversations set email_notified_through = now() - interval '26 hours', email_notified_at = null`);
    await processReplyEmails(db, async () => { throw new Error("email_rejected_500"); });
    expect(await notes()).toHaveLength(2);
  });
});

describe("a reply typed in Slack", () => {
  it("is tried again, behind the others, and its author is told when it never goes", async () => {
    const connection = randomUUID();
    const id = randomUUID();
    await db.execute(sql`
      insert into slack_connections (id, team_id, team_name, bot_user_id, bot_id, bot_token_box, signing_secret_box)
      values (${connection}, 'T0123', 'Example', 'U0999', 'B0999', ${sealSlackSecret("xoxb-0123456789abcdef")}, ${sealSlackSecret("signing-0123456789abcdef")})`);
    await db.execute(sql`
      insert into slack_inbox_settings (inbox_id, thread_replies, channel_id) values (${GENERAL}, 'visitor', 'C0123')
      on conflict (inbox_id) do update set thread_replies = 'visitor', channel_id = 'C0123'`);
    await db.execute(sql`
      insert into slack_inbound (id, connection_id, dedupe_key, kind, body) values (${id}, ${connection}, 'e1', 'reply',
        ${JSON.stringify({ channel: "C0123", threadTs: "1.1", ts: "1.2", slackUserId: "U0123", text: "On its way", hasFiles: false, conversationId: conversation, inboxId: GENERAL })}::jsonb)`);
    const profile = vi.fn(async () => { throw new Error("connection reset"); });
    const backend = { userProfile: profile } as unknown as SlackBackend;
    const notices = () => db.execute(sql`select ref->'notice'->>'code' as code from slack_deliveries where kind = 'refusal'`);

    expect(await processSlackInbound(db, backend)).toBe(1);
    // It waits its turn now: the same pass does not take it again.
    expect(await processSlackInbound(db, backend)).toBe(0);
    for (let n = 2; n <= 6; n++) {
      expect(await notices()).toHaveLength(0);
      await db.execute(sql`update slack_inbound set next_attempt_at = now()`);
      expect(await processSlackInbound(db, backend)).toBe(1);
    }
    expect(profile).toHaveBeenCalledTimes(6);
    expect(await db.execute(sql`select state, outcome from slack_inbound`)).toMatchObject([{ state: "failed", outcome: "relay_error" }]);
    expect(await notices()).toMatchObject([{ code: "failed" }]);
  });
});
