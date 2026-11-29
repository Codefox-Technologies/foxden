import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, invitees, jobOutbox, roomPlannedPeople, rooms, spaceReceipts, users } from "@/lib/db/schema";
import { tokenHash } from "@/lib/rooms/aliases";
import { invite, joinRoom } from "@/lib/rooms/invitees";
import { addItem } from "@/lib/rooms/items";
import { publishPreparedRoom } from "@/lib/rooms/publish-prepared";
import { createRoom, OPEN_AND_CHECKED, PUBLISH_FIRST, roomById, updateRoomSettings } from "@/lib/rooms/rooms";
import { visitRoom } from "@/lib/rooms/visitor";
import { defineSpaceType } from "@/lib/spaces/types";
import { writeDoc } from "@/lib/test/rooms";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { handleMcpMessage } from "./server";
import { call, ctxOf, key, type Caller } from "./test-calls";
import { libraryToolset } from "./tools";

/**
 * A room's door out over MCP (product owner): prepare_room's who_can_open, and publish_room,
 * unpublish_room, set_room_access and read_room_link. What is proved: the way in an agent prepares is a note on a held
 * room and no door until it is published; an agent publishes only where AI writes directly, and is refused with nothing
 * changed where AI suggests or reads; unpublishing closes every link and publishing again opens them; and a caller
 * with no right on the room is refused by each tool.
 */

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

const db = () => getDb();
let org: Org;
let admin: Caller & { role: "admin" };
let manager: Caller & { name: string };
let editor: Caller;
let stranger: Caller;
let agent: Caller;
let client: { id: string; slug: string; name: string };
let ourWork: string;

const asManager = () => ({ id: manager.id, organisationId: org.id, role: "member" as const, kind: "person" as const });
const tokenOf = (link: string) => link.split("/").filter(Boolean).pop()!;
const row = async (roomId: string) => (await roomById(db(), roomId))!;
const acts = async (roomId: string) => db().select({ action: audit.action, actorId: audit.actorId, detail: audit.detail }).from(audit).where(and(eq(audit.subjectKind, "room"), eq(audit.subjectId, roomId)));
const mails = async () => (await db().select().from(jobOutbox)).filter((j) => j.kind === "library.deliver.email.room-invite" && (j.payload as { organisationId?: string }).organisationId === org.id);
const prepare = (ctx: ReturnType<typeof ctxOf>, args: Record<string, unknown>) => call(ctx, "prepare_room", { idempotency_key: key(), ...args });
const tool = (who: Caller, name: string, args: Record<string, unknown>) => call(ctxOf(who), name, { ...(name === "read_room_link" ? {} : { idempotency_key: key() }), ...args });
const ana = { email: "ana@northwind.example", name: "Ana Silva" };

/** What clients' type lets AI do, for one test, then back to writing. */
async function withAgents<T>(agents: "suggest" | "read", run: () => Promise<T>): Promise<T> {
  await defineSpaceType(db(), admin, { key: "clients", agents });
  try {
    return await run();
  } finally {
    await defineSpaceType(db(), admin, { key: "clients", agents: "write" });
  }
}

/** A held room the agent prepared in the client space, with one item and one person. */
async function held(extra: Record<string, unknown> = {}): Promise<string> {
  const made = await prepare(ctxOf(agent), { space: client.slug, items: [{ page_id: ourWork }], people: [ana], ...extra });
  if (made.isError) throw new Error(made.data.message);
  return made.data.room.id;
}

beforeAll(async () => {
  org = await seedOrg();
  admin = { ...(await seedPerson(org, { role: "admin", name: "Ada Admin" })), role: "admin", kind: "person" };
  manager = { ...(await seedPerson(org, { name: "Mo Manager" })), kind: "person" };
  editor = { ...(await seedPerson(org, { name: "Ed Editor" })), kind: "person" };
  const other = await seedOrg();
  stranger = { ...(await seedPerson(other, { name: "Sam Stranger" })), kind: "person" };
  const ag = await seedPerson(org, { kind: "agent", name: "Desk Agent" });
  await db().update(users).set({ ownerUserId: admin.id }).where(eq(users.id, ag.id));
  agent = { ...ag, kind: "agent", role: "member" };
  // A client space as a fresh install's Clients type has it: AI writes there.
  client = await seedSpace(org, { kind: "client", visibility: "org", name: "Northwind Traders", members: [[manager.id, "manage"], [editor.id, "edit"]] });
  ourWork = await writeDoc(org, client.id, manager as never, "Our work", "# Our work\n\nTwelve weeks.");
});

describe("the tools", () => {
  it("are listed, each with a description and every parameter described", async () => {
    const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, ctxOf(agent), libraryToolset);
    const tools = (res!.result as { tools: Array<{ name: string; description: string; inputSchema: { properties: Record<string, { description?: string }> } }> }).tools;
    for (const name of ["publish_room", "unpublish_room", "set_room_access", "read_room_link"]) {
      const t = tools.find((x) => x.name === name)!;
      expect(t, name).toBeTruthy();
      expect(t.description.length, name).toBeGreaterThanOrEqual(40);
      for (const [param, schema] of Object.entries(t.inputSchema.properties)) expect(schema.description, `${name}.${param}`).toBeTruthy();
    }
    const prepareTool = tools.find((x) => x.name === "prepare_room")!;
    expect(Object.keys(prepareTool.inputSchema.properties)).toEqual(expect.arrayContaining(["who_can_open", "allowed_domains"]));
  });
});

describe("who can open a prepared room, said ahead", () => {
  it("is kept on the held room as a note, makes no link, and lets nobody in before it is published", async () => {
    const ctx = ctxOf(agent);
    const made = await prepare(ctx, { space: client.slug, items: [{ page_id: ourWork }], people: [ana], who_can_open: "open" });
    expect(made.data.room).toMatchObject({ held: true, who_can_open: "open", published_at: null });
    const roomId = made.data.room.id as string;
    expect(await row(roomId)).toMatchObject({ held: true, preparedAccess: "open", openLink: null, selfInvite: false, joinTokenHash: null, joinTokenSealed: null });
    const listed = (await call(ctxOf(manager), "list_rooms")).data.rooms.find((r: { id: string }) => r.id === roomId);
    expect(listed).toMatchObject({ held: true, who_can_open: "open" });
    // No link was made, and none is read.
    expect((await tool(agent, "read_room_link", { room: roomId })).data).toMatchObject({ link: null });
    // Should a link ever exist on the held room, it answers as an unknown one, and nobody joins by it.
    const forced = randomBytes(32).toString("base64url");
    await db().update(rooms).set({ joinTokenHash: tokenHash(forced) }).where(eq(rooms.id, roomId));
    expect((await visitRoom(db(), forced, undefined)).step).toBe("gone");
    expect(await db().transaction(async (tx) => joinRoom(tx, await row(roomId), "dana@globex.example", "Dana", new Date(), "open"))).toMatchObject({ ok: false });
    await db().update(rooms).set({ joinTokenHash: null }).where(eq(rooms.id, roomId));
    expect(await db().select().from(invitees).where(eq(invitees.roomId, roomId))).toEqual([]);

    // A person publishes it on its page: the way in is applied then, and the room's link is made then.
    const done = await publishPreparedRoom(db(), asManager(), roomId, { send: false });
    expect(done).toMatchObject({ invited: 1, sent: 0, sentTo: [], access: "open" });
    expect(await row(roomId)).toMatchObject({ held: null, preparedAccess: null, openLink: true, selfInvite: false, publishedBy: manager.id });
    expect(await visitRoom(db(), tokenOf(done.link!), undefined)).toMatchObject({ step: "join", open: true });
    expect((await acts(roomId)).map((a) => a.action)).toEqual(expect.arrayContaining(["room.published_prepared", "room.access"]));
  });

  it("stays named people where nothing is said, and a person's publish makes no room link", async () => {
    const roomId = await held();
    expect(await row(roomId)).toMatchObject({ preparedAccess: null });
    const done = await publishPreparedRoom(db(), asManager(), roomId, { send: false });
    expect(done).toMatchObject({ access: "named", link: null });
    expect(await row(roomId)).toMatchObject({ openLink: null, selfInvite: false, joinTokenHash: null });
  });

  it("refuses a company's domain with no domain named, at prepare time, and keeps one that can work", async () => {
    const ctx = ctxOf(agent);
    const before = (await db().select({ id: rooms.id }).from(rooms).where(eq(rooms.organisationId, org.id))).length;
    const refused = await prepare(ctx, { space: client.slug, who_can_open: "domain" });
    expect(refused.data).toMatchObject({ error: "refused" });
    expect(refused.data.message).toMatch(/needs the domain named: send allowed_domains/);
    expect((await db().select({ id: rooms.id }).from(rooms).where(eq(rooms.organisationId, org.id))).length).toBe(before);
    expect((await prepare(ctx, { space: client.slug, who_can_open: "everyone" })).data).toMatchObject({ error: "invalid-argument" });
    expect((await prepare(ctx, { space: client.slug, who_can_open: "domain", allowed_domains: ["not a domain"] })).data).toMatchObject({ error: "refused" });

    const made = await prepare(ctx, { space: client.slug, items: [{ page_id: ourWork }], who_can_open: "domain", allowed_domains: ["Northwind.example"] });
    expect(made.data.room).toMatchObject({ who_can_open: "domain", allowed_domains: ["northwind.example"] });
    const roomId = made.data.room.id as string;
    // Taking the domains away while it is prepared for a domain is refused, and changes nothing.
    const emptied = await prepare(ctx, { room: roomId, allowed_domains: [] });
    expect(emptied.data).toMatchObject({ error: "refused" });
    expect(await row(roomId)).toMatchObject({ preparedAccess: "domain", allowedDomains: ["northwind.example"], selfInvite: false, joinTokenHash: null });

    const done = await publishPreparedRoom(db(), asManager(), roomId, { send: false });
    expect(done.access).toBe("domain");
    expect(await visitRoom(db(), tokenOf(done.link!), undefined)).toMatchObject({ step: "join", open: false });
  });

  it("goes back with the session that said it", async () => {
    const roomId = await held();
    const ctx = ctxOf(agent);
    await prepare(ctx, { room: roomId, who_can_open: "open", allowed_domains: ["northwind.example"] });
    expect(await row(roomId)).toMatchObject({ preparedAccess: "open", allowedDomains: ["northwind.example"] });
    const reverted = await call(ctx, "revert_ai_session", { session_id: ctx.sessionId, idempotency_key: key() });
    expect(reverted.data.rooms).toEqual([expect.objectContaining({ room_id: roomId, outcome: "reverted" })]);
    expect(await row(roomId)).toMatchObject({ preparedAccess: null, allowedDomains: [] });
  });
});

describe("an agent publishes where AI writes directly", () => {
  it("publishes its prepared room, sends nothing unless asked, answers the room's link, and is audited as itself", async () => {
    const roomId = await held({ who_can_open: "open" });
    const before = (await mails()).length;
    const k = key();
    const done = await call(ctxOf(agent), "publish_room", { room: roomId, idempotency_key: k });
    expect(done.isError).toBeFalsy();
    expect(done.data).toMatchObject({ room: { id: roomId, held: false, who_can_open: "open", closed: false }, invited: 1, sent: [] });
    expect(done.data.room.published_at).toBeTruthy();
    expect(done.data.message).toMatch(/Nothing was sent/);
    expect(await visitRoom(db(), tokenOf(done.data.link), undefined)).toMatchObject({ step: "join", open: true });
    expect(await row(roomId)).toMatchObject({ held: null, ownerId: agent.id, publishedBy: agent.id, openLink: true, preparedAccess: null });
    expect((await mails()).length).toBe(before);
    const invited = await db().select().from(invitees).where(eq(invitees.roomId, roomId));
    expect(invited.map((i) => [i.email, i.sentAt, i.invitedBy])).toEqual([["ana@northwind.example", null, agent.id]]);
    expect(await db().select().from(roomPlannedPeople).where(eq(roomPlannedPeople.roomId, roomId))).toEqual([]);
    const log = await acts(roomId);
    expect(log.find((a) => a.action === "room.published_prepared")).toMatchObject({ actorId: agent.id, detail: { ai: true, access: "open", sent: 0 } });

    // A retry with its key applies nothing twice.
    const again = await call(ctxOf(agent), "publish_room", { room: roomId, idempotency_key: k });
    // It answers the link again, and that nobody was sent anything.
    expect(again.data).toMatchObject({ replayed: true, room: { id: roomId, held: false }, link: done.data.link, sent: [] });
    expect((await acts(roomId)).filter((a) => a.action === "room.published_prepared")).toHaveLength(1);
    // The link is read again, the same one, and reading it is recorded.
    expect((await tool(agent, "read_room_link", { room: roomId })).data.link).toBe(done.data.link);
    expect((await acts(roomId)).map((a) => a.action)).toContain("room.join_link_copied");
  });

  it("with send, mails the people it was prepared for and names each one in its answer", async () => {
    const roomId = await held();
    const before = (await mails()).length;
    const k = key();
    const done = await call(ctxOf(agent), "publish_room", { room: roomId, send: true, idempotency_key: k });
    expect(done.data).toMatchObject({ invited: 1, sent: [{ name: "Ana Silva", email: "ana@northwind.example" }], link: null, room: { who_can_open: "named" } });
    expect(done.data.message).toMatch(/Invitations were sent to Ana Silva \(ana@northwind\.example\)/);
    expect((await mails()).length).toBe(before + 1);
    // Someone a person invites and sends to afterwards is not that publish's.
    await invite(db(), asManager(), roomId, { name: "Cy", email: "cy@northwind.example", send: true });
    const mailed = (await mails()).length;
    // A retry names who that publish mailed, and mails nobody again.
    const again = await call(ctxOf(agent), "publish_room", { room: roomId, send: true, idempotency_key: k });
    expect(again.data).toMatchObject({ replayed: true, link: null, sent: [{ name: "Ana Silva", email: "ana@northwind.example" }] });
    expect(again.data.message).toMatch(/nothing was published or sent twice/);
    expect((await mails()).length).toBe(mailed);
  });

  it("says who can open it over what was prepared, with the domain it names", async () => {
    const roomId = await held({ who_can_open: "open" });
    const done = await tool(agent, "publish_room", { room: roomId, who_can_open: "domain", allowed_domains: ["northwind.example"] });
    expect(done.data).toMatchObject({ room: { who_can_open: "domain", allowed_domains: ["northwind.example"] } });
    expect(await visitRoom(db(), tokenOf(done.data.link), undefined)).toMatchObject({ step: "join", open: false });
  });

  it("publishes a person's draft for a person's own connection, and refuses send there", async () => {
    const roomId = await createRoom(db(), asManager(), { spaceId: client.id, preset: "custom", name: "Mo's room", preparedFor: null });
    const empty = await tool(manager, "publish_room", { room: roomId });
    expect(empty.data).toMatchObject({ error: "refused" });
    expect(empty.data.message).toMatch(/Add what the room shows/);
    await addItem(db(), asManager(), roomId, { pageId: ourWork, version: "latest" });
    expect((await tool(manager, "publish_room", { room: roomId, send: true })).data).toMatchObject({ error: "invalid-argument" });
    expect((await row(roomId)).publishedAt).toBeNull();
    const done = await tool(manager, "publish_room", { room: roomId, who_can_open: "open" });
    expect(done.data).toMatchObject({ room: { held: false, who_can_open: "open" }, invited: 0, sent: [] });
    expect(await row(roomId)).toMatchObject({ publishedBy: manager.id, openLink: true });
    expect((await acts(roomId)).map((a) => a.action)).toContain("room.published");
  });
});

describe("where AI only suggests, or only reads", () => {
  for (const agents of ["suggest", "read"] as const) {
    it(`refuses the agent every tool on ${agents}, a held room and a published one alike, and changes nothing`, async () => {
      const heldId = await held({ who_can_open: "open" });
      const liveId = await held({ who_can_open: "open" });
      const link = (await tool(agent, "publish_room", { room: liveId })).data.link as string;
      const snap = async () => JSON.stringify([await row(heldId), await row(liveId), (await acts(heldId)).length, (await acts(liveId)).length, (await db().select().from(invitees).where(eq(invitees.roomId, heldId))).length]);
      const before = await snap();
      await withAgents(agents, async () => {
        const calls: Array<[string, Record<string, unknown>]> = [
          ["publish_room", { room: heldId }],
          ["publish_room", { room: heldId, who_can_open: "domain", allowed_domains: ["elsewhere.example"] }],
          ["publish_room", { room: liveId }],
          ["unpublish_room", { room: liveId }],
          ["set_room_access", { room: liveId, who_can_open: "named" }],
          ["set_room_access", { room: liveId, who_can_open: "domain", allowed_domains: ["elsewhere.example"] }],
          ["read_room_link", { room: liveId }],
        ];
        for (const [name, args] of calls) {
          const r = await tool(agent, name, args);
          expect(r.data, name).toMatchObject({ error: "forbidden", who: { role: "a-person" } });
          expect(r.data.message, name).toMatch(agents === "suggest" ? /^AI only suggests in Clients/ : /^AI only reads in Clients/);
          expect(r.data.message, name).toMatch(/Leave the room as it is: a person who manages it does this on its page/);
          expect(JSON.stringify(r.data), name).not.toContain(tokenOf(link));
        }
        // A person's own connection is AI too: the same answer.
        expect((await tool(manager, "publish_room", { room: heldId })).data).toMatchObject({ error: "forbidden", who: { role: "a-person" } });
        // And the function itself refuses an agent, whoever calls it.
        await expect(publishPreparedRoom(db(), { ...agent, role: "member", kind: "agent" }, heldId, { send: false })).rejects.toThrow(/a person who manages it does this on its page/);
        expect(await snap()).toBe(before);
        // A person still publishes it, on its page.
        if (agents === "suggest") expect(await publishPreparedRoom(db(), asManager(), heldId, { send: false })).toMatchObject({ access: "open" });
      });
      expect((await visitRoom(db(), tokenOf(link), undefined)).step).toBe("join");
    });
  }
});

describe("unpublishing, publishing again and changing who can open a room", () => {
  it("unpublish closes every link, a person's and the room's own, and publish again opens each as it was", async () => {
    const roomId = await held({ who_can_open: "open" });
    const link = (await tool(agent, "publish_room", { room: roomId })).data.link as string;
    const cy = await invite(db(), asManager(), roomId, { name: "Cy", email: "cy@northwind.example", send: false });
    expect((await visitRoom(db(), tokenOf(cy.link), undefined)).step).toBe("open");

    const closed = await tool(agent, "unpublish_room", { room: roomId });
    expect(closed.data).toMatchObject({ room: { id: roomId, closed: true, who_can_open: "open" } });
    expect(closed.data.message).toMatch(/every link to it now says the room has closed/);
    expect((await visitRoom(db(), tokenOf(cy.link), undefined)).step).toBe("closed");
    expect((await visitRoom(db(), tokenOf(link), undefined)).step).toBe("closed");
    expect((await acts(roomId)).find((a) => a.action === "room.unpublished")).toMatchObject({ actorId: agent.id });

    const again = await tool(agent, "publish_room", { room: roomId });
    expect(again.data).toMatchObject({ room: { closed: false, who_can_open: "open" }, link, sent: [] });
    expect(again.data.message).toMatch(/published again/);
    expect((await visitRoom(db(), tokenOf(cy.link), undefined)).step).toBe("open");
    expect((await visitRoom(db(), tokenOf(link), undefined)).step).toBe("join");
  });

  it("set_room_access sets how many new people an open link lets in each hour, within the bounds, and every room answer says the number", async () => {
    const roomId = await held({ who_can_open: "open" });
    const published = await tool(agent, "publish_room", { room: roomId });
    // Unset, a room answers the default.
    expect(published.data).toMatchObject({ room: { who_can_open: "open", new_people_per_hour: 100 } });
    const set = await tool(agent, "set_room_access", { room: roomId, who_can_open: "open", new_people_per_hour: 25 });
    expect(set.data).toMatchObject({ room: { who_can_open: "open", new_people_per_hour: 25 } });
    expect(String(set.data.message)).toContain("Its link lets in 25 new people an hour.");
    expect(await row(roomId)).toMatchObject({ openLink: true, openJoinsHourly: 25 });
    expect(((await call(ctxOf(agent), "read_room", { room: roomId })).data.room as { new_people_per_hour: number }).new_people_per_hour).toBe(25);
    expect(((await call(ctxOf(agent), "list_rooms")).data.rooms as { id: string; new_people_per_hour: number }[]).find((r) => r.id === roomId)?.new_people_per_hour).toBe(25);
    // Left out, the room's own number stays.
    await tool(agent, "set_room_access", { room: roomId, who_can_open: "open" });
    expect((await row(roomId)).openJoinsHourly).toBe(25);
    // Outside the bounds, not a whole number, or with another way in: refused in words, and nothing changes (the way in neither).
    for (const bad of [0, 501, 2.5, "25"]) {
      const no = await tool(agent, "set_room_access", { room: roomId, who_can_open: "open", new_people_per_hour: bad });
      expect(no.data, String(bad)).toMatchObject({ error: "invalid-argument" });
    }
    const wrongWay = await tool(agent, "set_room_access", { room: roomId, who_can_open: "named", new_people_per_hour: 50 });
    expect(wrongWay.data).toMatchObject({ error: "invalid-argument" });
    expect(await row(roomId)).toMatchObject({ openLink: true, openJoinsHourly: 25 });
  });

  it("set_room_access keeps the link from one way in by it to the other, stops it for named people, and refuses a held room", async () => {
    const roomId = await held({ who_can_open: "open" });
    const link = (await tool(agent, "publish_room", { room: roomId })).data.link as string;
    const noDomain = await tool(agent, "set_room_access", { room: roomId, who_can_open: "domain" });
    expect(noDomain.data).toMatchObject({ error: "refused" });
    expect(await row(roomId)).toMatchObject({ openLink: true, selfInvite: false });
    const domain = await tool(agent, "set_room_access", { room: roomId, who_can_open: "domain", allowed_domains: ["northwind.example"] });
    expect(domain.data).toMatchObject({ link, room: { who_can_open: "domain", allowed_domains: ["northwind.example"] } });
    expect(await visitRoom(db(), tokenOf(link), undefined)).toMatchObject({ step: "join", open: false });
    const named = await tool(agent, "set_room_access", { room: roomId, who_can_open: "named" });
    expect(named.data).toMatchObject({ link: null, room: { who_can_open: "named" } });
    expect((await visitRoom(db(), tokenOf(link), undefined)).step).toBe("gone");
    expect((await tool(agent, "read_room_link", { room: roomId })).data).toMatchObject({ link: null });
    expect((await acts(roomId)).filter((a) => a.action === "room.access" && a.actorId === agent.id).length).toBeGreaterThanOrEqual(2);

    const heldId = await held();
    const refused = await tool(agent, "set_room_access", { room: heldId, who_can_open: "open", allowed_domains: ["northwind.example"] });
    expect(refused.data).toMatchObject({ error: "refused" });
    expect(await row(heldId)).toMatchObject({ held: true, openLink: null, allowedDomains: [] });
    expect((await tool(agent, "unpublish_room", { room: heldId })).data).toMatchObject({ error: "refused" });
    expect((await acts(heldId)).map((a) => a.action)).not.toContain("room.unpublished");
  });
});

describe("a refusal leaves nothing half done, and a draft takes no way in (the rooms security review, findings 2, 11 and 13)", () => {
  const receipt = (k: string) => db().select().from(spaceReceipts).where(and(eq(spaceReceipts.organisationId, org.id), eq(spaceReceipts.idempotencyKey, k)));
  const draft = async () => {
    const roomId = await createRoom(db(), asManager(), { spaceId: client.id, preset: "custom", name: "Mo's room", preparedFor: null });
    await addItem(db(), asManager(), roomId, { pageId: ourWork, version: "latest" });
    return roomId;
  };

  it("publish_room saves the domains it names and the publishing together or not at all, and a refused call keeps no receipt", async () => {
    const roomId = await draft();
    await updateRoomSettings(db(), asManager(), roomId, { verifyEveryVisit: true });
    const k = key();
    // The way in is refused (an open link on a room that checks every address): the domains sent with it are not saved either.
    const refused = await tool(manager, "publish_room", { room: roomId, who_can_open: "open", allowed_domains: ["northwind.example"], idempotency_key: k });
    expect(refused.data).toMatchObject({ error: "refused", message: OPEN_AND_CHECKED });
    expect(await row(roomId)).toMatchObject({ publishedAt: null, allowedDomains: [], openLink: null, joinTokenHash: null });
    expect((await acts(roomId)).map((a) => a.action)).not.toContain("room.published");
    expect(await receipt(k)).toHaveLength(0);
    // The key is free: the same key carries the corrected call, which is applied whole.
    const done = await tool(manager, "publish_room", { room: roomId, who_can_open: "domain", allowed_domains: ["northwind.example"], idempotency_key: k });
    expect(done.data).toMatchObject({ room: { who_can_open: "domain", allowed_domains: ["northwind.example"], reachable: true } });
    expect(await receipt(k)).toHaveLength(1);
    // A retry is answered and applies nothing twice.
    const again = await tool(manager, "publish_room", { room: roomId, who_can_open: "domain", allowed_domains: ["northwind.example"], idempotency_key: k });
    expect(again.data).toMatchObject({ replayed: true });
    expect((await acts(roomId)).filter((a) => a.action === "room.published")).toHaveLength(1);
  });

  it("set_room_access refuses a draft, and a refused way in leaves the room's domains as they were", async () => {
    const roomId = await draft();
    // Never published: no way in is set, in plain words, and the domains sent are not kept.
    const k = key();
    const early = await tool(manager, "set_room_access", { room: roomId, who_can_open: "domain", allowed_domains: ["northwind.example"], idempotency_key: k });
    expect(early.data).toMatchObject({ error: "refused", message: PUBLISH_FIRST });
    expect(await row(roomId)).toMatchObject({ allowedDomains: [], selfInvite: false, joinTokenHash: null });
    expect(await receipt(k)).toHaveLength(0);
    expect((await call(ctxOf(manager), "read_room", { room: roomId })).data.room).toMatchObject({ reachable: false, published_at: null });
    // Published to named people, with the address check on: opening it to anyone is refused, with the domains untouched.
    await tool(manager, "publish_room", { room: roomId, who_can_open: "named" });
    await updateRoomSettings(db(), asManager(), roomId, { verifyEveryVisit: true });
    const open = await tool(manager, "set_room_access", { room: roomId, who_can_open: "open", allowed_domains: ["other.example"] });
    expect(open.data).toMatchObject({ error: "refused", message: OPEN_AND_CHECKED });
    expect(await row(roomId)).toMatchObject({ allowedDomains: [], openLink: null, joinTokenHash: null, verifyEveryVisit: true });
    // read_room_link says what it does beyond reading: it is recorded, and its answer is a working link.
    const tools = ((await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, ctxOf(manager), libraryToolset))!.result as { tools: Array<{ name: string; description: string }> }).tools;
    expect(tools.find((t) => t.name === "read_room_link")!.description).toMatch(/recorded in the room's history, and what it answers is a working link/);
  });
});

describe("a caller with no right on the room", () => {
  it("is refused by each tool: one who does not manage it, and one who cannot see it, with nothing changed", async () => {
    const heldId = await held({ who_can_open: "open" });
    const liveId = await held({ who_can_open: "open" });
    const link = (await tool(agent, "publish_room", { room: liveId })).data.link as string;
    const before = JSON.stringify([await row(heldId), await row(liveId), (await acts(liveId)).length]);
    const calls: Array<[string, Record<string, unknown>]> = [
      ["publish_room", { room: heldId }],
      ["publish_room", { room: liveId }],
      ["unpublish_room", { room: liveId }],
      ["set_room_access", { room: liveId, who_can_open: "named" }],
      ["read_room_link", { room: liveId }],
    ];
    for (const [name, args] of calls) {
      // Ed may edit the space's pages, so he sees the room, and does not manage it.
      const ed = await tool(editor, name, args);
      expect(ed.data, name).toMatchObject({ error: "forbidden" });
      expect(ed.data.message, name).toMatch(/Only the room's owner and the people managing its space/);
      const sam = await tool(stranger, name, args);
      expect(sam.data, name).toMatchObject({ error: "not-found" });
      expect(JSON.stringify([ed.data, sam.data]), name).not.toContain(tokenOf(link));
    }
    expect(JSON.stringify([await row(heldId), await row(liveId), (await acts(liveId)).length])).toBe(before);
    // Its space's manager, on their own connection, may.
    expect((await tool(manager, "read_room_link", { room: liveId })).data.link).toBe(link);
  });
});
