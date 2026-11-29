import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { getVisitorConversation, sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { connectSlack, getSlackConnection } from "@/lib/slack/connection";
import { directBackend } from "@/lib/slack/direct";
import { forgetSlackProfiles } from "@/lib/slack/identity";
import { processSlackInbound } from "@/lib/slack/inbound";
import { processSlackDeliveries } from "@/lib/slack/outbox";
import { checkSlackChannel, getSlackInboxSettings, setSlackInboxSettings } from "@/lib/slack/settings";
import { startSlackSocket, type SlackSocketConnect } from "@/lib/slack/socket";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import { FAKE_APP_TOKEN, FAKE_TOKEN, startFakeSlack, type FakeSlack } from "./fakes/slack";

/**
 * Slice 6: Socket Mode, for a server Slack cannot reach.
 *
 * Nothing about what Culpeo sends changes — posts, card updates and `response_url` answers are outbound HTTPS from
 * this box either way. What changes is how a payload arrives, so these tests are about the envelope: that it is
 * acked only once it is stored, that a redelivery or a refresh cannot make it two, that a disconnect warning loses
 * nothing, and that Settings says when no worker is holding the connection open.
 */

const INBOX = "00000000-0000-4000-8000-000000000001";
const CHANNEL = "C0WEBSITE";
const CHANNEL_LINK = `https://fake.slack.com/archives/${CHANNEL}`;
const SLACK_USER = "U0ANA";

let db: Database;
let close: () => Promise<void>;
let fake: FakeSlack;
let admin: StaffUser;

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = "https://chat.example.test";
  process.env.ORG_NAME = "Example team";
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
  fake = await startFakeSlack();
});
afterAll(async () => {
  await fake.close();
  await close();
});
beforeEach(async () => {
  await resetTestDatabase();
  fake.reset();
  forgetSlackProfiles();
  fake.channel(CHANNEL, { name: "culpeo-website" });
  admin = await provisionUser(db, { email: "admin@example.test", password: "admin-password-12", name: "Ana Ruiz", role: "admin" });
  fake.member(SLACK_USER, { email: "admin@example.test", name: "Ana Ruiz" });
});

const backend = () => directBackend(fake.fetch);

/**
 * A socket at the port (lib/slack/socket.ts says why the fake is here rather than a WebSocket server): the test
 * pushes what Slack would push and reads what Culpeo sent back.
 */
type Pushed = { url: string; sent: unknown[]; closed: boolean; push(message: unknown): void };
function fakeSockets(): { sockets: Pushed[]; connect: SlackSocketConnect } {
  const sockets: Pushed[] = [];
  const connect: SlackSocketConnect = async (url, handlers) => {
    const entry: Pushed = { url, sent: [], closed: false, push: (message) => handlers.onMessage(JSON.stringify(message)) };
    sockets.push(entry);
    handlers.onOpen();
    return {
      send: (data) => entry.sent.push(JSON.parse(data)),
      close: () => {
        entry.closed = true;
        handlers.onClose();
      },
    };
  };
  return { sockets, connect };
}

async function connectSocket() {
  const current = await getSlackConnection(db, admin);
  return connectSlack(db, backend(), admin, {
    expectedRevision: current.revision, transport: "socket", botToken: FAKE_TOKEN, appToken: FAKE_APP_TOKEN,
  });
}

async function appInbox() {
  const current = await getSlackInboxSettings(db, admin, INBOX);
  await setSlackInboxSettings(db, admin, {
    inboxId: INBOX, expectedRevision: current.revision, delivery: "app", channel: CHANNEL_LINK,
    openThreadsFor: "every_conversation", threadReplies: "visitor",
  });
  await checkSlackChannel(db, backend(), admin, INBOX);
  await db.execute(sql`update slack_pacing set next_post_at = '-infinity'`);
}

async function drain(passes = 20) {
  for (let i = 0; i < passes; i++) {
    await db.execute(sql`update slack_pacing set next_post_at = '-infinity'`);
    await db.execute(sql`update slack_deliveries set next_attempt_at = clock_timestamp() where state in ('pending', 'failed')`);
    if (!(await processSlackDeliveries(db, backend(), { worker: "worker-a" }))) break;
  }
}

async function threaded(body = "Can we get a quote?") {
  const session = await startVisitorSession(db, { inboxSlug: "general", name: "Sam Lee" });
  const view = await sendVisitorMessage(db, session.token, { body, requestId: randomUUID() });
  await drain();
  const rows = await db.execute(sql`select thread_ts from slack_threads where conversation_id = ${view.id!}`);
  return { token: session.token, conversationId: view.id!, threadTs: String(rows[0]!.thread_ts) };
}

/** A thread reply, as Socket Mode wraps it: the HTTP body of an events_api POST, inside an envelope. */
function replyEnvelope(threadTs: string, text: string, options: { envelopeId?: string; eventId?: string; ts?: string } = {}) {
  return {
    envelope_id: options.envelopeId ?? randomUUID(),
    type: "events_api",
    accepts_response_payload: false,
    payload: {
      type: "event_callback",
      team_id: fake.team.id,
      event_id: options.eventId ?? `Ev${randomUUID().slice(0, 8)}`,
      event: { type: "message", channel: CHANNEL, user: SLACK_USER, ts: options.ts ?? "1900000500.000100", thread_ts: threadTs, text },
    },
  };
}

describe("Socket Mode", () => {
  it("relays a reply that arrived over the socket, and acks the envelope once it is stored", async () => {
    await connectSocket();
    await appInbox();
    const { token, conversationId, threadTs } = await threaded();
    const { sockets, connect } = fakeSockets();
    const manager = startSlackSocket(db, backend(), { connect });
    await manager.turn();
    expect(sockets).toHaveLength(1);
    // Opened with the app-level token, not the bot token, and only Slack's own socket host is accepted.
    expect(fake.calls.filter((c) => c.method === "apps.connections.open").map((c) => c.token)).toEqual([FAKE_APP_TOKEN]);
    expect(sockets[0]!.url).toMatch(/^wss:\/\/[a-z0-9.-]+\.slack\.com\//);

    sockets[0]!.push(replyEnvelope(threadTs, "Monday, promise.", { envelopeId: "env-1" }));
    await manager.settle();

    expect(sockets[0]!.sent).toEqual([{ envelope_id: "env-1" }]);
    expect(manager.acked).toBe(1);
    await processSlackInbound(db, backend());
    await drain();
    const seen = await getVisitorConversation(db, token);
    expect(seen.messages.filter((m) => m.body === "Monday, promise.")).toHaveLength(1);
    expect(await db.execute(sql`select source from messages where conversation_id = ${conversationId} and kind = 'outgoing'`)).toEqual([{ source: "slack" }]);
    await manager.stop();
  });

  it("processes one envelope once when it arrives on two connections, as a refresh can deliver it", async () => {
    await connectSocket();
    await appInbox();
    const { conversationId, threadTs } = await threaded();
    const { sockets, connect } = fakeSockets();
    const manager = startSlackSocket(db, backend(), { connect });
    await manager.turn();

    // Slack warns, Culpeo opens a replacement, and the same envelope arrives on both.
    const envelope = replyEnvelope(threadTs, "Monday, promise.", { envelopeId: "env-2", eventId: "EvSAME", ts: "1900000600.000100" });
    sockets[0]!.push(envelope);
    sockets[0]!.push({ type: "disconnect", reason: "warning" });
    await manager.settle();
    expect(sockets).toHaveLength(2);
    sockets[1]!.push(envelope);
    await manager.settle();

    // Two acks — one on each connection, since an ack goes back the way the envelope came — and one row.
    expect(manager.acked).toBe(2);
    expect(sockets[0]!.sent).toEqual([{ envelope_id: "env-2" }]);
    expect(sockets[1]!.sent).toEqual([{ envelope_id: "env-2" }]);
    expect(await db.execute(sql`select count(*)::int as n from slack_inbound where kind = 'reply'`)).toEqual([{ n: 1 }]);
    await processSlackInbound(db, backend());
    await drain();
    expect(await db.execute(sql`select count(*)::int as n from messages where conversation_id = ${conversationId} and kind = 'outgoing'`)).toEqual([{ n: 1 }]);
    await manager.stop();
  });

  it("does not ack an envelope it could not store, so Slack sends it again instead of Culpeo forgetting it", async () => {
    await connectSocket();
    await appInbox();
    const { threadTs } = await threaded();
    const { sockets, connect } = fakeSockets();
    // A database that works while the socket is opened and is down when the envelope arrives.
    let down = false;
    const flaky = new Proxy(db, {
      get(target, property, receiver) {
        if (down && (property === "execute" || property === "transaction")) {
          return async () => {
            throw new Error("database is down");
          };
        }
        return Reflect.get(target, property, receiver);
      },
    }) as Database;
    const manager = startSlackSocket(flaky, backend(), { connect });
    await manager.turn();
    expect(sockets).toHaveLength(1);

    down = true;
    sockets[0]!.push(replyEnvelope(threadTs, "Monday, promise.", { envelopeId: "env-3" }));
    await manager.settle();

    expect(sockets[0]!.sent).toEqual([]);
    expect(manager.acked).toBe(0);
    // Slack's redelivery, once the database is back, is accepted and acked — the message is not lost.
    down = false;
    sockets[0]!.push(replyEnvelope(threadTs, "Monday, promise.", { envelopeId: "env-3", eventId: "EvAGAIN", ts: "1900000700.000100" }));
    await manager.settle();
    expect(sockets[0]!.sent).toEqual([{ envelope_id: "env-3" }]);
    await manager.stop();
  });
});
