import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  growthHandoverSchema,
  type GrowthHandover,
} from "@codefox/shared/contracts/growth-culpeo.ts";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { getConversation, sendStaffMessage, updateConversation } from "@/lib/domain/staff";
import { getVisitorConversation, sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { processReplyEmails, type Sender } from "@/lib/email/reply-notifications";
import type { EmailMessage } from "@/lib/email/transport";
import { handOverFromGrowth, supportTalkingTo } from "@/lib/growth/handover";
import { conversationHandOver, conversationOpenWith } from "@codefox/shared/suite/growth-messages.ts";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";
import { POST } from "@/app/api/suite/call/route";
import { GET as resumeRoute } from "@/app/chat/[slug]/resume/route";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/**
 * Support and marketing hand people to each other (0043; `@codefox/shared/contracts/growth-culpeo.ts`): a mention from
 * Growth's inbox opens one conversation here, held by people, that reads as any other and whose reply reaches the
 * person by email when an address came with it; and Growth may ask whether an address has a conversation that is not
 * resolved. Both against the contract's golden messages.
 */
const GROWTH_SECRET = "growth-culpeo-pair-secret-0123456789abcdef";
const BASE = "https://chat.example.test";
const fixtures = JSON.parse(readFileSync(new URL("../packages/shared/src/contracts/fixtures/growth-culpeo.json", import.meta.url), "utf8")) as {
  handover: GrowthHandover; support: { email: string };
};
const handover = growthHandoverSchema.parse(fixtures.handover);

let db: Database;
let close: () => Promise<void>;
let admin: StaffUser;
let outbox: EmailMessage[];
const send: Sender = async (message) => { outbox.push(message); };

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = BASE;
  process.env.ORG_NAME = "Example team";
  process.env.GROWTH_CULPEO_SECRET = GROWTH_SECRET;
  process.env.GROWTH_ORIGIN = "https://growth.test.invalid";
  process.env.COMMUNICATIONS_RESEND_API_KEY = "re_test";
  process.env.COMMUNICATIONS_EMAIL_FROM = "support@example.test";
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
afterAll(async () => {
  delete process.env.COMMUNICATIONS_RESEND_API_KEY;
  delete process.env.COMMUNICATIONS_EMAIL_FROM;
  await close();
});
beforeEach(async () => {
  await resetTestDatabase();
  outbox = [];
  admin = await provisionUser(db, { email: "admin@example.test", password: "admin-password-12", name: "Ana Ruiz", role: "admin" });
});

const door = askerOf(POST, "communications", { growth: GROWTH_SECRET });
const conversations = async () =>
  (await db.execute(sql`
    select c.id, c.inbox_id, c.subject, c.status, c.handled_by, c.waiting_since is not null as waiting, ct.name, ct.email, ct.email_verified
    from conversations c join contacts ct on ct.id = c.contact_id order by c.created_at`)) as unknown as Array<Record<string, unknown>>;

describe("a mention handed over from Growth's inbox", () => {
  it("carries a reply written here to the address that came with it, and the email's link opens the chat on this conversation", async () => {
    const made = await handOverFromGrowth(db, handover);
    if (!made.ok) throw new Error(made.words);
    // Nothing goes to them because it was handed over.
    expect(await processReplyEmails(db, send)).toBe(0);
    // The reply email waits two minutes for a read; the mention is older than the reply, as it would be.
    await db.execute(sql`update messages set created_at = created_at - interval '10 minutes' where conversation_id = ${made.conversationId}`);
    const before = await getConversation(db, admin, made.conversationId);
    expect(before.replyReachesNobody).toBe(false);
    await sendStaffMessage(db, admin, made.conversationId, { body: "Sorry about the uprights, Priya. Two new ones leave today.", kind: "outgoing", requestId: randomUUID(), expectedVersion: before.version });
    await db.execute(sql`update messages set created_at = created_at - interval '2 minutes' where conversation_id = ${made.conversationId} and kind = 'outgoing'`);
    expect(await processReplyEmails(db, send)).toBe(1);
    expect(outbox[0]!.to).toBe(handover.email);
    expect(outbox[0]!.html).toContain("Two new ones leave today.");
    // The private note is never in what they are sent.
    expect(outbox[0]!.html).not.toContain("Handed over");
    expect(outbox[0]!.text).not.toContain("tamsin.reed");

    const link = /View and reply: (\S+)/.exec(outbox[0]!.text ?? "")?.[1];
    const opened = await resumeRoute(new Request(link!), { params: Promise.resolve({ slug: "general" }) });
    const cookie = (opened.headers.getSetCookie().at(-1) ?? "").split(";")[0]!;
    const token = decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1));
    const theirs = await getVisitorConversation(db, token);
    expect(theirs.id).toBe(made.conversationId);
    expect(theirs.messages.map((m) => m.kind)).toEqual(["incoming", "outgoing"]);
  });

  it("says so when no address came with it, since a reply written here then reaches nobody", async () => {
    const made = await handOverFromGrowth(db, { ...handover, email: null });
    if (!made.ok) throw new Error(made.words);
    expect((await getConversation(db, admin, made.conversationId)).replyReachesNobody).toBe(true);
  });

  it("opens through the suite door", async () => {
    expect(await door("growth", conversationHandOver, handover)).toMatchObject({ ok: true, data: { ok: true, created: true, inbox: "General" } });
    expect(await door("growth", conversationHandOver, { ...handover, mentionUrl: "not a link" })).toMatchObject({ ok: false, status: 400 });
    expect(await conversations()).toHaveLength(1);
  });
});

describe("whether support is talking to an address", () => {
  const ask = async (email: string) => {
    const said = await door("growth", conversationOpenWith, { email });
    if (!said.ok) throw new Error(JSON.stringify(said));
    return said.data;
  };

  it("is yes, since the conversation began, while one of theirs is not resolved; no once it is, and for anyone else", async () => {
    expect(await ask(fixtures.support.email)).toEqual({ open: false, since: null });
    const visitor = await startVisitorSession(db, { inboxSlug: "general", name: "Priya Nair", email: fixtures.support.email });
    const conversation = await sendVisitorMessage(db, visitor.token, { body: "Two uprights arrived bent.", requestId: randomUUID() });
    const [{ created_at: began }] = (await db.execute(sql`select created_at from conversations where id = ${conversation.id}`)) as unknown as Array<{ created_at: Date }>;
    // As typed by Growth, in any case: the address is matched as Culpeo keeps it.
    expect(await ask("Priya.Nair@Northgate-Stores.example")).toEqual({ open: true, since: new Date(began).toISOString() });
    expect(await ask("someone.else@northgate-stores.example")).toEqual({ open: false, since: null });

    const detail = await getConversation(db, admin, conversation.id!);
    await updateConversation(db, admin, conversation.id!, { status: "resolved", expectedVersion: detail.version });
    expect(await supportTalkingTo(db, fixtures.support.email)).toEqual({ open: false, since: null });
  });

  it("counts a conversation a hand-over opened", async () => {
    await handOverFromGrowth(db, handover);
    expect((await ask(handover.email!)).open).toBe(true);
  });
});
