import { and, eq, isNull } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, invitees, jobOutbox, notifications, pages, roomItems, roomPlannedPeople, roomPublications, rooms, users } from "@/lib/db/schema";
import { name } from "@/lib/history/history";
import { sentRecord } from "@/lib/history/sent";
import { newId } from "@/lib/ids";
import { addItems } from "@/lib/rooms/items";
import { addReference } from "@/lib/rooms/references/add";
import { invite, sendInvitations } from "@/lib/rooms/invitees";
import { roomLinkBox } from "@/lib/rooms/link-box";
import { tokenHash } from "@/lib/rooms/aliases";
import { snapshotOf } from "@/lib/rooms/prepare";
import { PUBLISH_IS_A_PERSONS, publishPreparedRoom } from "@/lib/rooms/publish-prepared";
import { createRoom, HELD_WORDS, setRoomAccess } from "@/lib/rooms/rooms";
import { visitRoom } from "@/lib/rooms/visitor";
import { defineSpaceType } from "@/lib/spaces/types";
import { writeDoc } from "@/lib/test/rooms";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { handleMcpMessage } from "./server";
import { call, ctxOf, key, type Caller } from "./test-calls";
import { libraryToolset } from "./tools";

/**
 * Agents may prepare rooms (build phase release 7, item 6; ruling D8): an agent chooses a room's items, versions,
 * order, gate and people over MCP in a room that does nothing until a person publishes it; the person publishes it in
 * one step, and only then does anything reach the people it is for. Each refusal is proved: an agent cannot publish,
 * send, or change a room an outsider may see, and what it prepares is undone with its session.
 */

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

const db = () => getDb();
let org: Org;
let admin: Caller & { role: "admin" };
let manager: Caller & { name: string };
let agent: Caller;
let client: { id: string; slug: string; name: string };
let rival: { id: string; slug: string; name: string };
let team: { id: string; slug: string; name: string };
let proposal: string;
let ourWork: string;
let internal: string;
let theirs: string;
let teamPage: string;

const asAgent = { get viewer() { return { ...agent, role: "member" as const, kind: "agent" as const }; } };
const asManager = () => ({ id: manager.id, organisationId: org.id, role: "member" as const, kind: "person" as const });
/** This organisation's queued deliveries: a fresh organisation, so every one is this file's. */
const outbox = async () => (await db().select().from(jobOutbox)).filter((j) => j.kind.startsWith("library.deliver.") && (j.payload as { organisationId?: string }).organisationId === org.id);
const people = { ana: { email: "ana@northwind.example", name: "Ana Silva", company: "Northwind Traders" }, ben: { email: "ben@northwind.example" } };

beforeAll(async () => {
  org = await seedOrg();
  admin = { ...(await seedPerson(org, { role: "admin", name: "Ada Admin" })), role: "admin", kind: "person" };
  manager = { ...(await seedPerson(org, { name: "Mo Manager" })), kind: "person" };
  const ag = await seedPerson(org, { kind: "agent", name: "Desk Agent" });
  await db().update(users).set({ ownerUserId: admin.id }).where(eq(users.id, ag.id));
  agent = { ...ag, kind: "agent", role: "member" };
  // A client space as a fresh install's Clients type has it: AI writes there, the agent reads it through the org rung.
  client = await seedSpace(org, { kind: "client", visibility: "org", name: "Northwind Traders", members: [[manager.id, "manage"]] });
  rival = await seedSpace(org, { kind: "client", visibility: "org", name: "Contoso", members: [[manager.id, "manage"]] });
  team = await seedSpace(org, { kind: "team", visibility: "org", name: "Sales", members: [[manager.id, "manage"]] });
  proposal = await writeDoc(org, client.id, manager as never, "Proposal", "# Proposal\n\nThe first cut.", "# Proposal\n\nA draft since.");
  await name(db(), asManager(), { pageId: proposal, version: 1, name: "First cut" });
  ourWork = await writeDoc(org, client.id, manager as never, "Our work", "# Our work\n\nTwelve weeks.");
  internal = await writeDoc(org, client.id, manager as never, "Pricing notes", "# Pricing notes\n\nOur margin.");
  await db().update(pages).set({ audience: "internal" }).where(eq(pages.id, internal));
  theirs = await writeDoc(org, rival.id, manager as never, "Contoso plan", "# Plan");
  teamPage = await writeDoc(org, team.id, manager as never, "Sales playbook", "# Playbook");
});

const prepare = (ctx: ReturnType<typeof ctxOf>, args: Record<string, unknown>) => call(ctx, "prepare_room", { idempotency_key: key(), ...args });

describe("an agent prepares a complete room end to end over MCP", () => {
  let ctx: ReturnType<typeof ctxOf>;
  let roomId: string;

  it("makes a held draft with its items, versions, order, gate and people, in one call of its own session", async () => {
    ctx = ctxOf(agent);
    const started = await call(ctx, "start_ai_session", { idempotency_key: key() });
    const made = await prepare(ctx, {
      space: client.slug,
      kind: "deal",
      items: [
        { page_id: ourWork },
        { page_id: proposal, version_name: "First cut", title: "The proposal", opens: "approval" },
      ],
      people: [people.ana, people.ben],
      session_id: started.data.session_id,
    });
    expect(made.isError).toBeFalsy();
    roomId = made.data.room.id;
    expect(made.data).toMatchObject({
      created: true,
      room: { name: "Northwind Traders Deal room", kind: "deal", prepared_for: "Northwind Traders", held: true, prepared_as: "draft", space: { id: client.id } },
      items: [
        { page_id: ourWork, title: "Our work", version: 1, opens: "now" },
        { page_id: proposal, title: "The proposal", version: 1, version_name: "First cut", opens: "approval" },
      ],
      gate: [{ kind: "owner-approval" }],
      people: [
        { name: "Ana Silva", email: "ana@northwind.example", company: "Northwind Traders", role: null },
        { name: "Ben", email: "ben@northwind.example", company: null, role: null },
      ],
      state: "ready",
      session_id: started.data.session_id,
    });
    expect(made.data.message).toMatch(/nothing is sent and no link works until a person who manages/);
  });

  it("sends nothing, mints no link, notifies no outsider, records no visit and publishes nothing", async () => {
    expect(await db().select().from(invitees).where(eq(invitees.roomId, roomId))).toEqual([]);
    expect(await outbox()).toEqual([]);
    expect(await db().select().from(roomPublications).where(eq(roomPublications.roomId, roomId))).toEqual([]);
    expect(await db().select().from(notifications).where(eq(notifications.roomId, roomId))).toEqual([]);
    const [room] = await db().select().from(rooms).where(eq(rooms.id, roomId));
    expect(room).toMatchObject({ held: true, ownerId: agent.id, preparedBy: agent.id, preparedAs: "draft", selfInvite: false, joinTokenHash: null, publishedAt: null });
    // Nothing reads as sent: the version the agent chose is not signed off until a person publishes it.
    expect((await sentRecord(db(), asManager(), proposal, [1])).get(1) ?? []).toEqual([]);
    const acts = (await db().select({ action: audit.action }).from(audit).where(and(eq(audit.subjectKind, "room"), eq(audit.subjectId, roomId)))).map((a) => a.action);
    expect(acts).not.toContain("room.item_added");
    expect(acts).not.toContain("room.invited");
  });

  it("is visible to the people managing the room's space, as held, with its people and no links", async () => {
    const listed = (await call(ctxOf(manager), "list_rooms")).data.rooms.find((r: { id: string }) => r.id === roomId);
    expect(listed).toMatchObject({ held: true, prepared_as: "draft", you_manage: true, invitees: 0 });
    expect(JSON.stringify(listed)).not.toMatch(/ana@/);
  });

  it("keeps a link answering as an unknown one while the room is held, should one ever exist", async () => {
    const token = "t".repeat(43);
    await db().insert(invitees).values({ id: newId("inv"), organisationId: org.id, roomId, tokenHash: tokenHash(token), name: "Stray", email: "stray@northwind.example", invitedBy: manager.id });
    expect(await visitRoom(db(), token, undefined)).toEqual({ step: "gone" });
    await db().delete(invitees).where(eq(invitees.roomId, roomId));
  });

  it("refuses every way to send or link from a held room, a person's included", async () => {
    await expect(invite(db(), asManager(), roomId, { name: "Cy", email: "cy@northwind.example", send: true })).rejects.toThrow(HELD_WORDS);
    await expect(sendInvitations(db(), asManager(), roomId, ["inv_x"])).rejects.toThrow(HELD_WORDS);
    await expect(setRoomAccess(db(), asManager(), roomId, "domain")).rejects.toThrow(HELD_WORDS);
    // A document from another product is published as it goes in, so it waits for the room too.
    await expect(addReference(db(), asManager(), roomId, { app: "corsac", id: "doc_x" } as never)).rejects.toThrow(HELD_WORDS);
  });

  it("lets a person publish it in one step, and only then does anything reach the people it is for", async () => {
    expect(await publishPreparedRoom(db(), asManager(), roomId, { send: true })).toMatchObject({ invited: 2, sent: 2, access: "named", link: null });
    const [room] = await db().select().from(rooms).where(eq(rooms.id, roomId));
    expect(room).toMatchObject({ held: null, ownerId: manager.id, publishedBy: manager.id });
    const invited = await db().select().from(invitees).where(eq(invitees.roomId, roomId));
    expect(invited.map((i) => i.email).sort()).toEqual(["ana@northwind.example", "ben@northwind.example"]);
    expect(invited.every((i) => i.sentAt && i.invitedBy === manager.id && i.tokenSealed)).toBe(true);
    expect((await outbox()).filter((j) => j.kind === "library.deliver.email.room-invite")).toHaveLength(2);
    expect(await db().select().from(roomPlannedPeople).where(eq(roomPlannedPeople.roomId, roomId))).toEqual([]);
    const pubs = await db().select().from(roomPublications).where(eq(roomPublications.roomId, roomId));
    expect(pubs.map((p) => [p.action, p.publishedBy])).toEqual([["added", manager.id], ["added", manager.id]]);
    // The person who published it signed off the version the agent chose.
    expect((await sentRecord(db(), asManager(), proposal, [1])).get(1)).toEqual([expect.objectContaining({ via: "room", action: "added", signs_off: true, by: "Mo Manager" })]);
    // And the link now opens the room.
    const token = roomLinkBox.decryptSecret(invited.find((i) => i.email.startsWith("ana"))!.tokenSealed!);
    expect((await visitRoom(db(), token, undefined)).step).toBe("open");
  });

  it("refuses the agent any change to the published room, a widening above all", async () => {
    for (const change of [{ people: [people.ana, { email: "eve@elsewhere.example" }] }, { items: [{ page_id: ourWork }, { page_id: proposal }, { page_id: theirs }] }, { name: "Renamed" }]) {
      const r = await prepare(ctx, { room: roomId, ...change });
      expect(r.data).toMatchObject({ error: "room-not-held", who: { role: "a-person" } });
      expect(r.data.message).toMatch(/This room is published, so an outsider may see it/);
    }
    expect((await db().select().from(invitees).where(eq(invitees.roomId, roomId))).length).toBe(2);
  });
});

describe("what an agent cannot do", () => {
  it("has no tool that sends or invites by itself, and publishes only through publish_room (where AI writes directly: room-publish.int.test.ts)", async () => {
    const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, ctxOf(agent), libraryToolset);
    const names = (res!.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(names).toContain("prepare_room");
    expect(names.filter((n) => /publish|send|invite|share_room/.test(n))).toEqual(["publish_room", "unpublish_room"]);
  });

  it("never changes a room a person made, even one nobody has seen", async () => {
    const mine = await createRoom(db(), asManager(), { spaceId: client.id, preset: "custom", name: "Mo's room", preparedFor: null });
    const r = await prepare(ctxOf(agent), { room: mine, items: [{ page_id: ourWork }] });
    expect(r.data).toMatchObject({ error: "room-not-held", who: { role: "a-person" } });
    expect(r.data.message).toMatch(/This room is not a held one \(a person made it on screen, or share_space did\)/);
    expect(await db().select().from(roomItems).where(eq(roomItems.roomId, mine))).toEqual([]);
  });

  it("refuses pages a room may not show, and a refused call changes nothing", async () => {
    const ctx = ctxOf(agent);
    const made = await prepare(ctx, { space: client.slug, items: [{ page_id: ourWork }] });
    const roomId = made.data.room.id;
    const before = await snapshotOf(db(), { id: roomId, organisationId: org.id });
    const refused = [
      [{ page_id: internal }, /marked internal, so it cannot go in a room/],
      [{ page_id: theirs }, /in Contoso's space, so it is for Contoso/],
      [{ page_id: teamPage }, /shows pages from its own space/],
      [{ page_id: proposal, opens: "nda" }, /has no NDA to open after yet/],
      [{ page_id: proposal, version: 9 }, /no version 9|no saved version/],
    ] as const;
    for (const [item, words] of refused) {
      const r = await prepare(ctx, { room: roomId, items: [{ page_id: ourWork }, item] });
      expect(r.data.error, JSON.stringify(item)).toBe("refused");
      expect(r.data.message).toMatch(words);
    }
    const blocked = await prepare(ctx, { room: roomId, people: [{ email: "not an address" }] });
    expect(blocked.data).toMatchObject({ error: "refused" });
    expect(await snapshotOf(db(), { id: roomId, organisationId: org.id })).toEqual(before);
  });

  it("answers a retry with its key once, making no second room, and refuses the key on another request", async () => {
    const ctx = ctxOf(agent);
    const k = key();
    const first = await call(ctx, "prepare_room", { space: client.slug, name: "Retry room", idempotency_key: k });
    const again = await call(ctx, "prepare_room", { space: client.slug, name: "Retry room", idempotency_key: k });
    expect(again.data).toMatchObject({ replayed: true, room: { id: first.data.room.id } });
    expect((await db().select().from(rooms).where(and(eq(rooms.organisationId, org.id), eq(rooms.name, "Retry room")))).length).toBe(1);
    expect((await call(ctx, "prepare_room", { space: client.slug, name: "Other", idempotency_key: k })).data.error).toBe("idempotency-key-reused");
  });

  it("publishes nothing when a person adds a page to a held room on screen", async () => {
    const made = await prepare(ctxOf(agent), { space: client.slug });
    const roomId = made.data.room.id;
    await addItems(db(), asManager(), roomId, [{ pageId: ourWork, version: "named" }]);
    expect(await db().select().from(roomPublications).where(eq(roomPublications.roomId, roomId))).toEqual([]);
    expect((await db().select().from(roomItems).where(and(eq(roomItems.roomId, roomId), isNull(roomItems.removedAt)))).length).toBe(1);
  });
});

describe("undo with the session", () => {
  it("deletes a held room the session made, and says so first in a dry run", async () => {
    const ctx = ctxOf(agent);
    const made = await prepare(ctx, { space: client.slug, items: [{ page_id: ourWork }], people: [people.ana] });
    const roomId = made.data.room.id;
    const dry = await call(ctx, "revert_ai_session", { session_id: ctx.sessionId, dry_run: true, idempotency_key: key() });
    expect(dry.data.rooms).toEqual([expect.objectContaining({ room_id: roomId, outcome: "deleted", message: expect.stringMatching(/^Would be deleted/) })]);
    expect((await db().select().from(rooms).where(eq(rooms.id, roomId)))[0]!.deletedAt).toBeNull();
    const k = key();
    const done = await call(ctx, "revert_ai_session", { session_id: ctx.sessionId, idempotency_key: k });
    expect(done.data.rooms).toEqual([expect.objectContaining({ room_id: roomId, outcome: "deleted" })]);
    expect((await db().select().from(rooms).where(eq(rooms.id, roomId)))[0]!.deletedAt).not.toBeNull();
    // A retry applies nothing twice and answers the same.
    expect((await call(ctx, "revert_ai_session", { session_id: ctx.sessionId, idempotency_key: k })).data.rooms).toEqual(done.data.rooms);
  });

  it("puts a held room another session made back as it was before this session's changes", async () => {
    const made = await prepare(ctxOf(agent), { space: client.slug, items: [{ page_id: ourWork }], people: [people.ana] });
    const roomId = made.data.room.id;
    const before = await snapshotOf(db(), { id: roomId, organisationId: org.id });
    const ctx = ctxOf(agent);
    await prepare(ctx, { room: roomId, name: "Changed", items: [{ page_id: proposal, opens: "approval" }], people: [people.ben] });
    const reverted = await call(ctx, "revert_ai_session", { session_id: ctx.sessionId, idempotency_key: key() });
    expect(reverted.data.rooms).toEqual([expect.objectContaining({ room_id: roomId, outcome: "reverted" })]);
    expect(await snapshotOf(db(), { id: roomId, organisationId: org.id })).toEqual(before);
    // The session carries on after its revert, and a second revert puts the room back again: its own revert was no one else's change.
    await prepare(ctx, { room: roomId, items: [{ page_id: proposal }] });
    const again = await call(ctx, "revert_ai_session", { session_id: ctx.sessionId, idempotency_key: key() });
    expect(again.data.rooms).toEqual([expect.objectContaining({ room_id: roomId, outcome: "reverted" })]);
    expect(await snapshotOf(db(), { id: roomId, organisationId: org.id })).toEqual(before);
  });

  it("leaves a room someone changed since, and a room a person published, for a person", async () => {
    const ctx = ctxOf(agent);
    const changed = (await prepare(ctx, { space: client.slug, items: [{ page_id: ourWork }] })).data.room.id;
    await addItems(db(), asManager(), changed, [{ pageId: proposal, version: "named" }]);
    const shipped = (await prepare(ctx, { space: client.slug, items: [{ page_id: ourWork }] })).data.room.id;
    await publishPreparedRoom(db(), asManager(), shipped, { send: false });
    const r = await call(ctx, "revert_ai_session", { session_id: ctx.sessionId, idempotency_key: key() });
    const outcomes = Object.fromEntries(r.data.rooms.map((x: { room_id: string; outcome: string }) => [x.room_id, x.outcome]));
    expect(outcomes).toEqual({ [changed]: "changed-since", [shipped]: "published" });
    expect((await db().select().from(rooms).where(eq(rooms.id, changed)))[0]).toMatchObject({ deletedAt: null, held: true });
    expect((await db().select().from(rooms).where(eq(rooms.id, shipped)))[0]).toMatchObject({ deletedAt: null, held: null });
  });
});

describe("agents' reach per space type", () => {
  it("on suggest, a room is a suggestion a person accepts by publishing it; on read, nothing is made", async () => {
    await defineSpaceType(db(), admin, { key: "clients", agents: "suggest" });
    try {
      const ctx = ctxOf(agent);
      const made = await prepare(ctx, { space: client.slug, items: [{ page_id: ourWork }], people: [people.ana] });
      expect(made.data).toMatchObject({ room: { held: true, prepared_as: "suggestion" } });
      expect(made.data.message).toMatch(/^Held as a suggestion/);
      // Its own suggestion it may still change.
      expect((await prepare(ctx, { room: made.data.room.id, items: [{ page_id: proposal }] })).isError).toBeFalsy();
      // Where AI only suggests, publishing stays a person's: the agent is refused, and the person's publish accepts it.
      await expect(publishPreparedRoom(db(), asAgent.viewer, made.data.room.id, { send: false })).rejects.toThrow(PUBLISH_IS_A_PERSONS);
      expect(await publishPreparedRoom(db(), asManager(), made.data.room.id, { send: false })).toMatchObject({ invited: 1, sent: 0 });

      await defineSpaceType(db(), admin, { key: "clients", agents: "read" });
      const refused = await prepare(ctx, { space: client.slug, items: [{ page_id: ourWork }] });
      expect(refused.data).toMatchObject({ error: "forbidden", who: { role: "admins" } });
      expect(refused.data.message).toMatch(/^AI only reads in Clients/);
    } finally {
      await defineSpaceType(db(), admin, { key: "clients", agents: "write" });
    }
  });
});

describe("the page a prepared room opens onto (home)", () => {
  const homes = async (roomId: string) =>
    (await db().select({ pageId: roomItems.pageId, isHome: roomItems.isHome }).from(roomItems).where(and(eq(roomItems.roomId, roomId), isNull(roomItems.removedAt)))).filter((i) => i.isHome).map((i) => i.pageId);

  it("marks the item the room opens onto, moves it when another is marked, keeps it when unsaid, and clears it on false", async () => {
    const ctx = ctxOf(agent);
    const made = await prepare(ctx, { space: client.slug, kind: "custom", items: [{ page_id: ourWork, home: true }, { page_id: proposal }] });
    expect(made.isError).toBeFalsy();
    const roomId = made.data.room.id as string;
    expect(made.data.items.map((i: { page_id: string; home: boolean }) => [i.page_id, i.home])).toEqual([[ourWork, true], [proposal, false]]);
    expect(await homes(roomId)).toEqual([ourWork]);

    await prepare(ctx, { room: roomId, items: [{ page_id: ourWork }, { page_id: proposal, home: true }] });
    expect(await homes(roomId)).toEqual([proposal]);
    await prepare(ctx, { room: roomId, items: [{ page_id: ourWork }, { page_id: proposal }] });
    expect(await homes(roomId)).toEqual([proposal]);
    await prepare(ctx, { room: roomId, items: [{ page_id: ourWork }, { page_id: proposal, home: false }] });
    expect(await homes(roomId)).toEqual([]);

    await prepare(ctx, { room: roomId, items: [{ page_id: ourWork, home: true }] });
    await publishPreparedRoom(db(), asManager(), roomId, { send: false });
    expect(await homes(roomId)).toEqual([ourWork]);
  });

  it("refuses two homes and a home that is not true or false, changing nothing", async () => {
    const ctx = ctxOf(agent);
    const two = await prepare(ctx, { space: client.slug, items: [{ page_id: ourWork, home: true }, { page_id: proposal, home: true }] });
    expect(two.data.message).toMatch(/one home/);
    const word = await prepare(ctx, { space: client.slug, items: [{ page_id: ourWork, home: "yes" }] });
    expect(word.data).toMatchObject({ error: "invalid-argument" });
    expect(word.data.message).toMatch(/home is true or false/);
  });
});
