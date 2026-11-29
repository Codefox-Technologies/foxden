/**
 * Archive and delete (0094, ./lifecycle.ts) hold in the readers and writers made after the spaces pass gated its
 * neighbours: the list of what changed, Duplicate, a file's words on its page, the rooms picker, adding a page or a
 * whole space to a room, and "Share this space". An archived space is read by its address and offered nowhere, and
 * nothing is written to it or newly shown from it; a deleted one is not there for anyone.
 */
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { readableFileText } from "@/lib/files/read";
import { listChanges } from "@/lib/pages/changes";
import { addItems } from "@/lib/rooms/items";
import { findPages } from "@/lib/rooms/picker";
import { createRoom, setRoomsMayShow } from "@/lib/rooms/rooms";
import { shareSpace } from "@/lib/rooms/share-space";
import { addSpaceToRoom } from "@/lib/rooms/whole";
import { duplicatePage, PAGE_NOT_FOUND } from "@/lib/templates/copy";
import { writeDoc } from "@/lib/test/rooms";
import { seedFilePage, seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { archiveSpace, deleteSpace, unarchiveSpace } from "./lifecycle";

const db = () => getDb();

/** Two organisation-wide team spaces one person manages: Handbook (closed in each test) with a page and a file, and Sales with a room. */
async function world() {
  const org = await seedOrg();
  const manager = await seedPerson(org, { name: "Mo Manager" });
  const closing = await seedSpace(org, { visibility: "org", name: "Handbook", members: [[manager.id, "manage"]] });
  const open = await seedSpace(org, { visibility: "org", name: "Sales", members: [[manager.id, "manage"]] });
  const pageId = await writeDoc(org, closing.id, manager as never, "Holiday rota", "# Holiday rota\n\nWho is away.");
  const fileId = await seedFilePage(org, closing.id, { title: "Agreement.docx", text: "Master services agreement.", authorId: manager.id });
  const kept = await writeDoc(org, open.id, manager as never, "Price list", "# Price list\n");
  return { org, manager, closing, open, pageId, fileId, kept };
}

describe("the list of what changed", () => {
  it("leaves out an archived space's pages and the space itself, and has them back once it is restored", async () => {
    const w = await world();
    expect((await listChanges(db(), w.manager)).spaces.map((s) => s.name).sort()).toEqual(["Handbook", "Sales"]);
    await archiveSpace(db(), w.manager, w.closing.id);
    const archived = await listChanges(db(), w.manager);
    expect(archived.rows.map((r) => r.title)).toEqual(["Price list"]);
    expect(archived.total).toBe(1);
    expect(archived.spaces.map((s) => s.name)).toEqual(["Sales"]);
    // Asked for by its address, it still narrows to nothing.
    expect((await listChanges(db(), w.manager, { space: w.closing.slug })).total).toBe(0);
    await unarchiveSpace(db(), w.manager, w.closing.id);
    expect((await listChanges(db(), w.manager)).total).toBe(3);
  });

  it("has nothing of a deleted space", async () => {
    const w = await world();
    await deleteSpace(db(), w.manager, w.closing.id, w.closing.name);
    const after = await listChanges(db(), w.manager);
    expect(after.rows.map((r) => r.title)).toEqual(["Price list"]);
    expect(after.spaces.map((s) => s.name)).toEqual(["Sales"]);
  });
});

describe("Duplicate", () => {
  it("is refused in an archived space in the archive's words, and writes nothing", async () => {
    const w = await world();
    await archiveSpace(db(), w.manager, w.closing.id);
    const refused = await duplicatePage(w.manager, { pageId: w.pageId });
    expect(refused).toMatchObject({ ok: false, reason: "forbidden", message: expect.stringMatching(/Handbook is archived/) });
    await unarchiveSpace(db(), w.manager, w.closing.id);
    // Only the original and the file are there: no copy was left behind.
    expect((await findPages(db(), w.manager, { spaceId: w.closing.id })).map((p) => p.title).sort()).toEqual(["Agreement.docx", "Holiday rota"]);
  });

  it("answers as for a page that is not there once its space is deleted", async () => {
    const w = await world();
    await deleteSpace(db(), w.manager, w.closing.id, w.closing.name);
    expect(await duplicatePage(w.manager, { pageId: w.pageId })).toEqual({ ok: false, reason: "not-found", message: PAGE_NOT_FOUND });
  });
});

describe("a file's words on its page", () => {
  it("are still read in an archived space, as the page is, and by nobody once the space is deleted", async () => {
    const w = await world();
    await archiveSpace(db(), w.manager, w.closing.id);
    expect(await readableFileText(db(), w.manager, w.fileId, 1)).toEqual({ text: "Master services agreement.", more: false });
    await unarchiveSpace(db(), w.manager, w.closing.id);
    await deleteSpace(db(), w.manager, w.closing.id, w.closing.name);
    expect(await readableFileText(db(), w.manager, w.fileId, 1)).toBeNull();
  });
});

describe("a room and a closed space", () => {
  it("is offered no page of an archived space, and takes none: not a page, not the space whole", async () => {
    const w = await world();
    await setRoomsMayShow(db(), w.manager, w.closing.id, true);
    const roomId = await createRoom(db(), w.manager, { spaceId: w.open.id, preset: "custom", name: "Proposal", preparedFor: null });
    expect((await findPages(db(), w.manager, { q: "rota" })).map((p) => p.id)).toEqual([w.pageId]);
    await archiveSpace(db(), w.manager, w.closing.id);

    // The picker: by words, by the space, and by the ids of what was opened lately.
    expect(await findPages(db(), w.manager, { q: "rota" })).toEqual([]);
    expect(await findPages(db(), w.manager, { spaceId: w.closing.id })).toEqual([]);
    expect((await findPages(db(), w.manager, { ids: [w.pageId, w.kept] })).map((p) => p.id)).toEqual([w.kept]);
    // Whoever holds the page's id is told why, and nothing is added.
    await expect(addItems(db(), w.manager, roomId, [{ pageId: w.pageId, version: "latest" }])).rejects.toThrow(/Handbook, which is archived/);
    await expect(addSpaceToRoom(db(), w.manager, roomId, w.closing.id)).rejects.toThrow(/Handbook is archived/);

    await unarchiveSpace(db(), w.manager, w.closing.id);
    expect(await addItems(db(), w.manager, roomId, [{ pageId: w.pageId, version: "latest" }])).toHaveLength(1);
  });

  it("is not made by Share this space for an archived space, in the archive's words, nor for a deleted one", async () => {
    const w = await world();
    await archiveSpace(db(), w.manager, w.closing.id);
    await expect(shareSpace(db(), w.manager, w.closing.id, { keepsUp: true })).rejects.toThrow(/Handbook is archived, so nothing in it can change/);
    await unarchiveSpace(db(), w.manager, w.closing.id);
    await deleteSpace(db(), w.manager, w.closing.id, w.closing.name);
    await expect(shareSpace(db(), w.manager, w.closing.id, { keepsUp: true })).rejects.toThrow();
    await expect(findPages(db(), w.manager, { q: "rota" })).resolves.toEqual([]);
  });
});
