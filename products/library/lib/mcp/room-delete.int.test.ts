import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, spaceReceipts, users } from "@/lib/db/schema";
import { roomFacts } from "@/lib/rooms/builder";
import { invite } from "@/lib/rooms/invitees";
import { addItem } from "@/lib/rooms/items";
import { createRoom, publishRoom, roomById } from "@/lib/rooms/rooms";
import { visitRoom } from "@/lib/rooms/visitor";
import { defineSpaceType } from "@/lib/spaces/types";
import { writeDoc } from "@/lib/test/rooms";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { call, ctxOf, key, type Caller } from "./test-calls";

/**
 * Deleting a room and bringing it back over MCP (the room's page had Delete room with Undo, and no tool
 * did either): `delete_room`, `restore_room`, and `list_rooms` with `deleted`. What is proved: the room's manager
 * deletes it where AI writes directly, every link then answers as an unknown one, and restoring brings each back as
 * it was; a retry never applies twice; and a caller with no right on the room, or in a space where AI only suggests,
 * changes nothing.
 */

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
const acts = async (roomId: string) => (await db().select({ action: audit.action, actorId: audit.actorId }).from(audit).where(and(eq(audit.subjectKind, "room"), eq(audit.subjectId, roomId)))).filter((a) => a.action === "room.deleted" || a.action === "room.restored");
const tool = (who: Caller, name: string, args: Record<string, unknown>) => call(ctxOf(who), name, { idempotency_key: key(), ...args });
const listed = async (who: Caller, deleted?: boolean) => ((await call(ctxOf(who), "list_rooms", deleted === undefined ? {} : { deleted })).data.rooms as Array<{ id: string; deleted_at?: string }>).map((r) => r.id);

/** A published room in the client space with one item and one person, and that person's link. */
async function published(name = "Northwind: the proposal") {
  const roomId = await createRoom(db(), asManager(), { spaceId: client.id, preset: "custom", name, preparedFor: "Northwind Traders" });
  await addItem(db(), asManager(), roomId, { pageId: ourWork, version: "latest" });
  await publishRoom(db(), asManager(), roomId, "named", await roomFacts(db(), (await roomById(db(), roomId))!));
  const { link } = await invite(db(), asManager(), roomId, { email: "ana@northwind.example", name: "Ana Silva", send: false });
  return { roomId, token: tokenOf(link) };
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
  client = await seedSpace(org, { kind: "client", visibility: "org", name: "Northwind Traders", members: [[manager.id, "manage"], [editor.id, "edit"], [ag.id, "manage"]] });
  ourWork = await writeDoc(org, client.id, manager as never, "Our work", "# Our work\n\nTwelve weeks.");
});

describe("delete_room", () => {
  it("deletes a room its manager names: every link answers as an unknown one, it leaves list_rooms, and what went is said", async () => {
    const { roomId, token } = await published();
    expect((await visitRoom(db(), token, undefined)).step).not.toBe("gone");
    const done = await tool(manager, "delete_room", { room: roomId });
    expect(done.isError).toBeFalsy();
    expect(done.data).toMatchObject({ room: { id: roomId, name: "Northwind: the proposal", space: { id: client.id } }, state: "deleted", went: { links_stopped_for_people: 1, visits_kept: 0 }, replayed: false });
    expect(done.data.room.deleted_at).toBeTruthy();
    expect(done.data.message).toContain("restore_room");
    // Nothing of its people's addresses or its links is in the answer.
    expect(JSON.stringify(done.data)).not.toContain("ana@northwind.example");
    expect(JSON.stringify(done.data)).not.toContain(token);
    expect((await roomById(db(), roomId))!.deletedAt).toBeInstanceOf(Date);
    expect((await visitRoom(db(), token, undefined)).step).toBe("gone");
    expect(await listed(manager)).not.toContain(roomId);
    expect(await listed(manager, true)).toContain(roomId);
    expect(await acts(roomId)).toEqual([{ action: "room.deleted", actorId: manager.id }]);
    // Every other room tool answers it as a room that is not there.
    expect((await call(ctxOf(manager), "read_room", { room: roomId })).data).toMatchObject({ error: "not-found" });
  });

  it("applies once per key: a retry answers the room as it stands, and the same key for another room is refused", async () => {
    const { roomId } = await published("Retried");
    const other = await published("Another");
    const k = key();
    const first = await call(ctxOf(manager), "delete_room", { room: roomId, idempotency_key: k });
    expect(first.data).toMatchObject({ state: "deleted", replayed: false });
    const again = await call(ctxOf(manager), "delete_room", { room: roomId, idempotency_key: k });
    expect(again.data).toMatchObject({ state: "deleted", replayed: true });
    expect(again.data.went).toBeUndefined();
    expect((await acts(roomId)).length).toBe(1);
    expect((await call(ctxOf(manager), "delete_room", { room: other.roomId, idempotency_key: k })).data).toMatchObject({ error: "idempotency-key-reused" });
    expect((await roomById(db(), other.roomId))!.deletedAt).toBeNull();
    // A new key on a room already deleted says so, and writes nothing more.
    expect((await tool(manager, "delete_room", { room: roomId })).data).toMatchObject({ state: "deleted", replayed: false, message: expect.stringContaining("deleted already") });
    expect((await acts(roomId)).length).toBe(1);
    // Restored since, the first key's retry says the room is back, and does not delete it again.
    await tool(manager, "restore_room", { room: roomId });
    expect((await call(ctxOf(manager), "delete_room", { room: roomId, idempotency_key: k })).data).toMatchObject({ state: "active", replayed: true });
    expect((await roomById(db(), roomId))!.deletedAt).toBeNull();
    // With no key at all nothing runs.
    expect((await call(ctxOf(manager), "delete_room", { room: roomId })).isError).toBe(true);
    expect((await roomById(db(), roomId))!.deletedAt).toBeNull();
  });

  it("is refused with nothing changed for someone who only sees the room, for another organisation, and where AI does not write directly", async () => {
    const { roomId, token } = await published("Kept");
    const receipts = async () => (await db().select({ k: spaceReceipts.idempotencyKey }).from(spaceReceipts).where(eq(spaceReceipts.spaceId, client.id))).length;
    const before = await receipts();
    expect((await tool(editor, "delete_room", { room: roomId })).data).toMatchObject({ error: "forbidden", message: expect.stringContaining("Only the room's owner") });
    expect((await tool(stranger, "delete_room", { room: roomId })).data).toMatchObject({ error: "not-found" });
    expect((await tool(manager, "delete_room", { room: "rom_does_not_exist" })).data).toMatchObject({ error: "not-found" });
    await defineSpaceType(db(), admin, { key: "clients", agents: "suggest" });
    try {
      const refused = await tool(agent, "delete_room", { room: roomId });
      expect(refused.data).toMatchObject({ error: "forbidden", who: { role: "a-person" } });
      expect(refused.data.message).toContain("Deleting a room and restoring one are a person's here");
    } finally {
      await defineSpaceType(db(), admin, { key: "clients", agents: "write" });
    }
    expect((await roomById(db(), roomId))!.deletedAt).toBeNull();
    expect((await visitRoom(db(), token, undefined)).step).not.toBe("gone");
    expect(await acts(roomId)).toEqual([]);
    expect(await receipts()).toBe(before);
    // Where AI writes directly, an agent that manages the room's space deletes it, as itself.
    expect((await tool(agent, "delete_room", { room: roomId })).data).toMatchObject({ state: "deleted" });
    expect(await acts(roomId)).toEqual([{ action: "room.deleted", actorId: agent.id }]);
  });
});

describe("restore_room", () => {
  it("brings a deleted room back as it was: published, in the list, and every link answering again", async () => {
    const { roomId, token } = await published("Brought back");
    await tool(manager, "delete_room", { room: roomId });
    expect((await visitRoom(db(), token, undefined)).step).toBe("gone");
    const k = key();
    const back = await call(ctxOf(manager), "restore_room", { room: roomId, idempotency_key: k });
    expect(back.data).toMatchObject({ room: { id: roomId, name: "Brought back", reachable: true }, state: "active", was: "deleted", replayed: false });
    expect(back.data.room.published_at).toBeTruthy();
    expect((await roomById(db(), roomId))!.deletedAt).toBeNull();
    expect((await visitRoom(db(), token, undefined)).step).not.toBe("gone");
    expect(await listed(manager)).toContain(roomId);
    expect(await listed(manager, true)).not.toContain(roomId);
    expect((await acts(roomId)).map((a) => a.action)).toEqual(["room.deleted", "room.restored"]);
    // A retry restores nothing twice; a room that was never deleted is said to be as it was.
    expect((await call(ctxOf(manager), "restore_room", { room: roomId, idempotency_key: k })).data).toMatchObject({ state: "active", was: "deleted", replayed: true });
    expect((await tool(manager, "restore_room", { room: roomId })).data).toMatchObject({ state: "active", was: "active", replayed: false });
    expect((await acts(roomId)).length).toBe(2);
  });

  it("is refused for someone who does not manage the room, and a deleted room stays unseen by anyone outside it", async () => {
    const { roomId } = await published("Not theirs");
    await tool(manager, "delete_room", { room: roomId });
    expect((await tool(editor, "restore_room", { room: roomId })).data).toMatchObject({ error: "forbidden" });
    expect((await tool(stranger, "restore_room", { room: roomId })).data).toMatchObject({ error: "not-found" });
    expect(await listed(stranger, true)).not.toContain(roomId);
    expect((await roomById(db(), roomId))!.deletedAt).toBeInstanceOf(Date);
    expect((await call(ctxOf(manager), "list_rooms", { deleted: "yes" })).data).toMatchObject({ error: "invalid-argument" });
  });
});
