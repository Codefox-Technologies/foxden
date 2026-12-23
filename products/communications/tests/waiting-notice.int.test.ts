import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readPreferencesChange } from "@codefox/shared/notifications/email";
import type { EmailWhen } from "@codefox/shared/notifications/email";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

const sent = vi.hoisted(() => [] as Array<{ to: string; subject: string }>);
vi.mock("@/lib/email/transport", () => ({
  emailAvailable: () => true,
  sendEmail: async (mail: { to: string; subject: string }) => { sent.push({ to: mail.to, subject: mail.subject }); },
}));
const { conn, inbox, notify } = await import("@/lib/domain/notifications");

/** A conversation whose customer waits is one notice in a person's bell, whatever happens to it meanwhile. */
let db: Database;
let close: () => Promise<void>;
let ada: StaffUser;

beforeAll(async () => {
  Object.assign(process.env, {
    APP_SECRET: "a-communications-test-secret-long-enough", DATABASE_URL: TEST_DATABASE_URL, BASE_URL: "https://chat.example.test", ORG_NAME: "Example team",
  });
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
afterAll(async () => close());
beforeEach(async () => {
  await resetTestDatabase();
  sent.length = 0;
  ada = await provisionUser(db, { email: "ada@example.test", password: "member-password-12", name: "Ada", role: "member" });
});

const chat = async () => {
  const { token } = await startVisitorSession(db, { inboxSlug: "general", name: "Maya" });
  const say = async (body: string) => (await sendVisitorMessage(db, token, { body, requestId: randomUUID() })).id!;
  return { say, id: await say("Where is my order?") };
};
const bell = () => inbox.list(conn(db), ada.id);
const choose = async (choices: Record<string, EmailWhen>, shown: Record<string, boolean> = {}) =>
  inbox.applyPreferences(conn(db), ada.id, readPreferencesChange({ choices, inbox: shown }, await inbox.preferences(conn(db), ada.id))!);
const handoff = (id: string) => notify(db, { kind: "agent_handoff", conversationId: id, actorName: "Assistant", to: "assignee_or_everyone" });

describe("a waiting conversation", () => {
  it("is one notice through a start, more lines and a handoff, and two conversations are two", async () => {
    const { say, id } = await chat();
    await say("Hello?");
    await handoff(id);
    await say("Anybody?");
    expect((await bell()).map(({ title, count, topic }) => ({ title, count, topic }))).toEqual([{ title: "Maya wrote again", count: 2, topic: "visitor_replied" }]);
    await chat();
    expect(await bell()).toHaveLength(2);
  });

  it("takes the place of the notice they had read", async () => {
    const { say } = await chat();
    await inbox.markRead(conn(db), ada.id);
    await say("Hello?");
    expect((await bell()).map(({ title, count, readAt }) => ({ title, count, readAt }))).toEqual([{ title: "Maya wrote again", count: 1, readAt: null }]);
  });

  it("keeps what was read when they switched the next kind off, and a mention or an assignment stays its own", async () => {
    await choose({}, { visitor_replied: false });
    const { say, id } = await chat();
    await inbox.markRead(conn(db), ada.id);
    await say("Hello?");
    expect((await bell()).map((n) => n.topic)).toEqual(["conversation_new"]);
    await notify(db, { kind: "note_mention", conversationId: id, actorName: "Tess", to: [ada.id] });
    await notify(db, { kind: "conversation_assigned", conversationId: id, actorName: "Tess", to: [ada.id] });
    expect(await bell()).toHaveLength(3);
  });

  it("shows in the bell when an earlier kind was kept out of it", async () => {
    await choose({ conversation_new: "now" }, { conversation_new: false });
    const { say } = await chat();
    expect(await bell()).toEqual([]);
    await say("Hello?");
    expect((await bell()).map((n) => n.title)).toEqual(["Maya wrote again"]);
  });

  it("leaves the notice in sight as it was when the next kind is only emailed", async () => {
    await choose({ visitor_replied: "now" }, { visitor_replied: false });
    const { say } = await chat();
    await say("Hello?");
    expect((await bell()).map((n) => n.title)).toEqual(["Maya started a conversation"]);
    expect(sent).toEqual([{ to: ada.email, subject: "Maya wrote again" }]);
  });

  it("still names their client after more lines and a handoff, until they have read it", async () => {
    const { say, id } = await chat();
    await notify(db, { kind: "client_conversation", conversationId: id, actorName: "Somebody giving Priya's email", to: [ada.id] });
    await say("Hello?");
    await handoff(id);
    expect((await bell()).map((n) => n.title)).toEqual(["Somebody giving Priya's email started a conversation"]);
    expect(await inbox.unread(conn(db), ada.id)).toBe(1);
    await inbox.markRead(conn(db), ada.id, (await bell()).map((n) => n.id));
    await say("Anybody?");
    expect((await bell()).map(({ title, count }) => ({ title, count }))).toEqual([{ title: "Maya wrote again", count: 1 }]);
  });

  it("mails each kind they asked for once, and again only after they have read or cleared it", async () => {
    await choose({ visitor_replied: "now", agent_handoff: "now" });
    const { say, id } = await chat();
    expect(sent).toEqual([]);
    await say("Hello?");
    await handoff(id);
    await say("Anybody?");
    expect(sent.map((mail) => mail.subject)).toEqual(["Maya wrote again", "Assistant handed a conversation to people"]);
    await inbox.markRead(conn(db), ada.id, (await bell()).map((n) => n.id));
    await say("Still here");
    expect(sent).toHaveLength(3);
    await inbox.clear(conn(db), ada.id, (await bell()).map((n) => n.id));
    await say("Bye");
    expect(sent).toHaveLength(4);
  });
});
