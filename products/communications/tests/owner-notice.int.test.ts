import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { answers } from "@codefox/shared/suite/door.ts";
import { contactByEmail } from "@codefox/shared/suite/fennec-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { readPreferencesChange } from "@codefox/shared/notifications/email";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { conn, inbox } from "@/lib/domain/notifications";
import { processOwnerLookups } from "@/lib/domain/owner-notice";
import { getConversation, updateConversation } from "@/lib/domain/staff";
import { sendVisitorMessage, setVisitorEmail, startVisitorSession } from "@/lib/domain/visitor";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/** Whoever looks after a client in Fennec hears once when somebody using that client's email starts a conversation. */
const PRIYA = "priya@quillbrook.example";
let db: Database;
let close: () => Promise<void>;
let owner: StaffUser;
let asked: unknown[];

beforeAll(async () => {
  Object.assign(process.env, {
    APP_SECRET: "a-communications-test-secret-long-enough", DATABASE_URL: TEST_DATABASE_URL, BASE_URL: "https://chat.example.test", ORG_NAME: "Example team",
    CULPEO_FENNEC_SECRET: "culpeo-fennec-pair-secret-0123456789abcdef", FENNEC_ORIGIN: "https://crm.test.invalid",
  });
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
afterAll(async () => close());
beforeEach(async () => {
  await resetTestDatabase();
  asked = [];
  owner = await person("ada");
});

const person = (name: string) => provisionUser(db, { email: `${name}@example.test`, password: "member-password-12", name, role: "member" });
const bell = async (id: string) => (await inbox.list(conn(db), owner.id)).filter((n) => n.href?.endsWith(id)).map((n) => n.topic);
/** Fennec, answering that these people (by who owns each) have the email; or not answering. */
const fennec = (...owners: Array<string | null>) => standInDoor("fennec", "culpeo-fennec-pair-secret-0123456789abcdef", [answers(contactByEmail, (ask) => {
  asked.push(ask);
  return { matches: owners.map((ownerEmail, i) => ({ contactId: `cnt_${i}`, name: i ? "Pat Nand" : "Priya Nand", company: null, deal: null, lead: null, url: "https://crm.test.invalid/contacts/x", ownerEmail })) };
})]);
const down = (async () => { throw new Error("connect ECONNREFUSED"); }) as typeof fetch;
const chat = async (email?: string) => {
  const { token } = await startVisitorSession(db, { inboxSlug: "general", name: "Whoever", email });
  const say = async (body: string) => (await sendVisitorMessage(db, token, { body, requestId: randomUUID() })).id!;
  return { token, say, id: await say("My card number is on the invoice") };
};
const heard = async (who = owner) => (await inbox.list(conn(db), who.id)).filter((n) => n.topic === "client_conversation");
const work = (fetchImpl: typeof fetch) => processOwnerLookups(db, { fetchImpl });

describe("the owner's notice", () => {
  it("comes once, opens the conversation, claims no identity and quotes nothing; a second message and a reopening add none", async () => {
    const { say, id } = await chat(PRIYA);
    await work(fennec(owner.email));
    const [notice] = await heard();
    expect(notice).toMatchObject({ title: "Somebody giving Priya Nand's email started a conversation", href: `/inbox?conversation=${id}` });
    expect(JSON.stringify(notice)).not.toContain("card number");
    // Nobody is looking, and the request says so rather than naming a reader.
    expect(asked).toEqual([{ email: PRIYA, owner: true }]);

    await inbox.markRead(conn(db), owner.id);
    await say("Hello?");
    await updateConversation(db, owner, id, { status: "resolved", expectedVersion: (await getConversation(db, owner, id)).version });
    await say("It broke again");
    await work(fennec(owner.email));
    expect(asked).toHaveLength(1);
    // They read whose client it is; what came after took its place, and it was not written again.
    expect(await bell(id)).toEqual(["visitor_replied"]);
    expect(await db.execute(sql`select 1 from inbox_notices where topic = 'client_conversation'`)).toHaveLength(1);
  });

  it("waits for an email given later, and a corrected one never tells a second time", async () => {
    const { token } = await chat();
    await work(fennec(owner.email));
    expect(asked).toEqual([]);
    await setVisitorEmail(db, token, { email: PRIYA });
    await work(fennec(owner.email));
    await setVisitorEmail(db, token, { email: "other@quillbrook.example" });
    await work(fennec(owner.email));
    expect(await heard()).toHaveLength(1);
  });

  it("never reaches an owner who may not open that conversation, is switched off, or has no Culpeo", async () => {
    const outsider = await person("sam");
    await db.execute(sql`delete from inbox_grants where user_id = ${outsider.id}`);
    const left = await person("lee");
    await db.execute(sql`update users set status = 'deactivated' where id = ${left.id}`);
    for (const email of [outsider.email, left.email, "nobody@example.test"]) {
      await chat(PRIYA);
      expect(await work(fennec(email))).toBe(1);
    }
    expect(await db.execute(sql`select 1 from inbox_notices where topic = 'client_conversation'`)).toHaveLength(0);
  });

  it("takes the place of New conversations in the owner's bell, and somebody who holds it already is not told", async () => {
    const teammate = await person("tess");
    const { id } = await chat(PRIYA);
    expect(await bell(id)).toEqual(["conversation_new"]);
    await work(fennec(owner.email));
    expect(await bell(id)).toEqual(["client_conversation"]);
    expect((await inbox.list(conn(db), teammate.id)).map((n) => n.topic)).toEqual(["conversation_new"]);

    const held = await chat(PRIYA);
    await updateConversation(db, owner, held.id, { assigneeId: owner.id, expectedVersion: (await getConversation(db, owner, held.id)).version });
    await work(fennec(owner.email));
    expect(await bell(held.id)).not.toContain("client_conversation");
  });

  it("guesses between two owners by telling neither, and names nobody when one owner has both people", async () => {
    await chat(PRIYA);
    await work(fennec(owner.email, "ben@example.test"));
    expect(await heard()).toEqual([]);
    await chat(PRIYA);
    await work(fennec(owner.email, owner.email));
    expect((await heard()).map((n) => n.title)).toEqual(["Somebody giving the email of a client of yours started a conversation"]);
  });

  it("asks a Fennec that is down again later, and the message was never at stake", async () => {
    const { id } = await chat(PRIYA);
    expect(await work(down)).toBe(0);
    expect((await getConversation(db, owner, id)).messages).toHaveLength(1);
    expect(await work(fennec(owner.email))).toBe(0);
    await db.execute(sql`update owner_lookups set next_attempt_at = now()`);
    await work(fennec(owner.email));
    expect(await heard()).toHaveLength(1);
  });

  it("is off with its own switch, as Admin's merged inbox sends it", async () => {
    const change = readPreferencesChange({ choices: {}, inbox: { client_conversation: false } }, await inbox.preferences(conn(db), owner.id));
    await inbox.applyPreferences(conn(db), owner.id, change!);
    const { id } = await chat(PRIYA);
    await work(fennec(owner.email));
    // The general notice stays: switching this one off must not lose them the conversation.
    expect(await bell(id)).toEqual(["conversation_new"]);
  });
});
