import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { answers } from "@codefox/shared/suite/door.ts";
import { workMake, workPlaces, workRead, type WorkItem } from "@codefox/shared/suite/work-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { conn, inbox } from "@/lib/domain/notifications";
import { getConversation, sendStaffMessage } from "@/lib/domain/staff";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { makeWorkFrom, markTold, noteWorkFinished, placesForWork, workOf } from "@/lib/work/service";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/** A conversation becomes work in Sechura, says where it stands, and asks for the reply when it is done. */
const SECRET = "culpeo-sechura-secret-0123456789abcdef01";
const ORIGIN = "https://work.test.invalid";
let db: Database;
let close: () => Promise<void>;
let ada: StaffUser;
let id: string;
let asked: Array<Record<string, unknown>>;
let item: WorkItem;

beforeAll(async () => {
  Object.assign(process.env, {
    APP_SECRET: "a-communications-test-secret-long-enough", DATABASE_URL: TEST_DATABASE_URL, BASE_URL: "https://chat.example.test", ORG_NAME: "Example team",
    CULPEO_SECHURA_SECRET: SECRET, SECHURA_ORIGIN: ORIGIN,
  });
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
afterAll(async () => close());

const person = async (name: string, sees = true) => {
  const user = await provisionUser(db, { email: `${name}@example.test`, password: "member-password-12", name, role: "member" });
  // A new member has the only inbox; one who may not see it had it taken away.
  if (!sees) await db.execute(sql`delete from inbox_grants where user_id = ${user.id}`);
  return user;
};
const sechura = standInDoor("sechura", SECRET, [
  answers(workPlaces, (ask) => { asked.push(ask); return { state: "found" as const, boards: [{ id: "brd_1", name: "Fixes" }], suggested: "brd_1" }; }),
  answers(workMake, (ask) => { asked.push(ask); return ask.boardId === "gone" ? { state: "board_gone" as const } : { state: "made" as const, item }; }),
  answers(workRead, () => ({ state: "found" as const, items: [item] })),
]);
const down = (async () => { throw new Error("connect ECONNREFUSED"); }) as typeof fetch;
const make = (over = {}, fetchImpl = sechura, who = ada) => makeWorkFrom(db, who, id, { id: randomUUID(), boardId: "brd_1", title: "Export is empty", details: "It says 0 rows", ...over }, { fetchImpl });
const bell = async (who: StaffUser) => (await inbox.list(conn(db), who.id)).filter((n) => n.topic === "work_finished");
const finish = (done = true) => noteWorkFinished(db, { sourceId: id, itemId: item.id, done });
const reply = async () => sendStaffMessage(db, ada, id, { body: "It works again.", kind: "outgoing", requestId: randomUUID(), expectedVersion: (await getConversation(db, ada, id)).version });

beforeEach(async () => {
  await resetTestDatabase();
  asked = [];
  item = { id: "0f8fad5b-d9cb-469f-a165-70867728950e", title: "Export is empty", board: "Fixes", stage: "Doing", done: false, due: "2027-01-08", people: ["Ruth"], url: `${ORIGIN}/records/0f8fad5b-d9cb-469f-a165-70867728950e` };
  ada = await person("ada");
  const { token } = await startVisitorSession(db, { inboxSlug: "general", name: "Priya", email: "priya@quillbrook.example" });
  id = (await sendVisitorMessage(db, token, { body: "The export is empty", requestId: randomUUID() })).id!;
});

describe("a conversation becomes work", () => {
  it("asks as the person, with the conversation's address, and shows where the item stands", async () => {
    expect(await workOf(db, ada, id, { fetchImpl: down })).toEqual({ linked: true, items: [] });
    expect(await placesForWork(db, ada, id, { fetchImpl: sechura })).toMatchObject({ suggested: "brd_1" });
    await make();
    expect(asked).toEqual([
      { viewerEmail: ada.email, client: { emails: ["priya@quillbrook.example"], companyIds: [] } },
      expect.objectContaining({ viewerEmail: ada.email, title: "Export is empty", source: { id, url: expect.stringContaining(id) } }),
    ]);
    expect((await workOf(db, ada, id, { fetchImpl: sechura })).items).toMatchObject([{ done: false, tell: false, now: { stage: "Doing", due: "2027-01-08", people: ["Ruth"] } }]);
    // Sechura off: the conversation still says what became of it.
    expect((await workOf(db, ada, id, { fetchImpl: down })).items).toMatchObject([{ title: "Export is empty", url: item.url, now: null }]);
  });

  it("keeps nothing when Sechura is down, refuses the board, or answers with an address that is not its own", async () => {
    await expect(make({}, down)).rejects.toMatchObject({ code: "work_unreachable" });
    await expect(make({ boardId: "gone" })).rejects.toMatchObject({ code: "work_board_gone" });
    item = { ...item, url: "https://elsewhere.example/records/1" };
    await expect(make()).rejects.toMatchObject({ code: "work_unreachable" });
    expect((await workOf(db, ada, id, { fetchImpl: down })).items).toEqual([]);
  });

  it("is closed to a colleague who may not see the inbox", async () => {
    const eve = await person("eve", false);
    await expect(make({}, sechura, eve)).rejects.toMatchObject({ status: 404 });
    await expect(workOf(db, eve, id, { fetchImpl: sechura })).rejects.toMatchObject({ status: 404 });
    expect(asked).toEqual([]);
  });
});

describe("when it is done", () => {
  it("tells the maker once, sends the customer nothing, and is settled by the reply", async () => {
    await make();
    const before = (await getConversation(db, ada, id)).messages.length;
    expect(await finish()).toEqual({ state: "noted" });
    expect(await finish()).toEqual({ state: "noted" });
    expect(await bell(ada)).toMatchObject([{ title: '"Export is empty" is done' }]);
    expect((await getConversation(db, ada, id)).messages).toHaveLength(before);
    expect((await workOf(db, ada, id, { fetchImpl: down })).items).toMatchObject([{ done: true, tell: true }]);
    await reply();
    expect((await workOf(db, ada, id, { fetchImpl: down })).items).toMatchObject([{ done: true, tell: false }]);
  });

  it("tells whoever holds the conversation instead of its maker, and asks again after a reopening", async () => {
    const bo = await person("bo");
    await make();
    await db.execute(sql`update conversations set assignee_id = ${bo.id} where id = ${id}`);
    await finish();
    expect([await bell(ada), await bell(bo)].map((n) => n.length)).toEqual([0, 1]);
    const [work] = (await workOf(db, bo, id, { fetchImpl: down })).items;
    await markTold(db, bo, id, work!.id);
    expect((await workOf(db, bo, id, { fetchImpl: down })).items[0]!.tell).toBe(false);
    await finish(false);
    await finish();
    expect((await workOf(db, bo, id, { fetchImpl: down })).items[0]!.tell).toBe(true);
  });

  it("knows nothing of an item no conversation made", async () => {
    expect(await noteWorkFinished(db, { sourceId: id, itemId: "someone-elses", done: true })).toEqual({ state: "unknown" });
  });
});
