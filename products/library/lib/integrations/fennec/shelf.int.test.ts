/**
 * A client's or deal's page in Fennec is told only what the person asking would see here. The attack is a
 * question asked in the name of somebody with no place here, or with less of one.
 */
import { buildFennecClientShelf, buildFennecCompanyEvent } from "@codefox/shared/contracts/library-fennec.ts";
import { randomId } from "@codefox/shared/ids/index.ts";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { getDb } from "@/lib/db/client";
import { rooms, spaces, users, versions } from "@/lib/db/schema";
import { createRoomFor } from "@/lib/rooms/create-for";
import { noPlaceFor } from "@/lib/rooms/for-whom";
import { createRoom, listRooms } from "@/lib/rooms/rooms";
import { setMemberRight, setSpaceVisibility } from "@/lib/spaces/write";
import { seedOrg, seedPage, seedPerson, type Org } from "@/lib/test/shell-factories";
import { receiveFennec } from "./receive";

const db = () => getDb();
/** An id as Fennec makes them. */
const fen = (prefix: string) => `${prefix}_${randomId(12)}`;
let org: Org;
let boss: Awaited<ReturnType<typeof seedPerson>>;
let ruth: Awaited<ReturnType<typeof seedPerson>>;
let cole: Awaited<ReturnType<typeof seedPerson>>;
let company: { id: string; name: string };
let spaceId: string;
let clock = 0;

const send = async (body: unknown) => {
  const got = await receiveFennec(db(), body);
  if (!got.ok) throw new Error(got.error);
  return got.answer;
};
/** Each message a minute after the last, unless `at` says otherwise. */
const tick = () => new Date(Date.UTC(2026, 0, 1) + ++clock * 60_000);

beforeEach(async () => {
  org = await seedOrg();
  boss = await seedPerson(org, { role: "admin" });
  ruth = await seedPerson(org);
  cole = await seedPerson(org);
  company = { id: fen("cmp"), name: "Santini Tiles" };
  await send(buildFennecCompanyEvent({ type: "fennec.company.created", orgId: org.id, id: fen("lev"), company, emittedAt: tick() }));
  spaceId = (await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.linkedRecordId, company.id))))[0]!.id;
});

describe("what a deal's page in Fennec is told", () => {
  const ask = (viewerEmail: string, dealId: string) => send(buildFennecClientShelf({ orgId: org.id, id: fen("lev"), companyId: company.id, dealId, viewerEmail }));

  it("lists the client's pages and the deal's rooms as the person asking sees them here", async () => {
    await setMemberRight(db(), boss, spaceId, ruth.id, "edit");
    const page = await seedPage(org, spaceId, { title: "Proposal", authorId: ruth.id, markdown: "Racking" });
    const edited = new Date("2031-05-06T07:08:09.000Z");
    await db().insert(versions).values({ id: fen("ver"), organisationId: org.id, pageId: page.id, number: 2, markdown: "Racking, two sites", authorIds: [ruth.id], channel: "editor", createdAt: edited });
    const dealId = fen("dl");
    const roomId = await createRoom(db(), ruth, { spaceId, preset: "deal", name: "Santini", preparedFor: null, fennecDealId: dealId });
    expect(await ask(ruth.email, dealId)).toMatchObject({ state: "found", space: { edits: true, total: 1, pages: [{ id: page.id, title: "Proposal", changedAt: edited.toISOString() }] }, rooms: [{ id: roomId, state: "draft", people: 0 }] });
    // Somebody who only reads the space sees its pages and no room, as in Library.
    expect(await listRooms(db(), cole)).toEqual([]);
    expect(await ask(cole.email, dealId)).toMatchObject({ space: { edits: false, total: 1 }, rooms: [] });
    // Another deal's room is not this deal's.
    expect(await ask(ruth.email, fen("dl"))).toMatchObject({ rooms: [] });
    await setSpaceVisibility(db(), boss, spaceId, "private");
    expect(await ask(cole.email, dealId)).toEqual({ state: "found", space: null, rooms: [] });
    expect((await db().select().from(rooms).where(eq(rooms.id, roomId)))[0]!.spaceId).toBe(spaceId);
  });

  it("tells nothing to somebody with no place here", async () => {
    await db().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, cole.id));
    expect(await ask(cole.email, fen("dl"))).toEqual({ state: "no_access" });
    expect(await ask("stranger@example.com", fen("dl"))).toEqual({ state: "no_access" });
  });
});

describe("a deal's room with no client space to go to", () => {
  it("says why, truly, and goes where the person says", async () => {
    const deal = { companyId: company.id, companyName: company.name };
    expect((await noPlaceFor(db(), cole, deal)).says).toContain("You can read the space of Santini Tiles but not add to it");
    expect((await noPlaceFor(db(), cole, { companyId: null, companyName: null, unread: true })).says).toContain("did not say");
    await db().update(spaces).set({ archivedAt: new Date() }).where(eq(spaces.id, spaceId));
    expect(await noPlaceFor(db(), boss, deal)).toEqual({ says: expect.stringContaining("is archived"), ask: null });
    const dealId = fen("dl");
    const ask = { for: `deal:${dealId}`, fennecDeal: dealId, name: "Santini" };
    await expect(createRoomFor(db(), cole, ask)).rejects.toThrow("Choose the space it goes in");
    const own = await ensurePersonalSpace(db(), cole as never);
    const id = await createRoomFor(db(), cole, { ...ask, spaceId: own });
    expect((await db().select().from(rooms).where(eq(rooms.id, id)))[0]).toMatchObject({ spaceId: own, fennecDealId: dealId });
  });
});
