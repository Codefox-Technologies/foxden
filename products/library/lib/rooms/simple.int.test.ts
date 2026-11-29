/**
 * Sharing a few documents, the short way to a room (lib/rooms/simple.ts; owner), against the database.
 * It is a path through what rooms already do, so what it must never do is go round them: it offers a document with
 * the picker's own reason where the picker would refuse it, makes no room when one ticked document cannot go in, and
 * the room it makes is published and shared by the room's own rules (a blocked domain, a room nobody may publish).
 */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { roomItems, rooms } from "@/lib/db/schema";
import { classifyPage } from "@/lib/pages/classification";
import { seedRoomWorld, writeDoc, type RoomWorld } from "@/lib/test/rooms";
import { seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { roomFacts } from "./builder";
import { inviteMany } from "./invitees";
import { addItems } from "./items";
import { findPages, pickerSpaces } from "./picker";
import { setBrand } from "@/lib/render/brand";
import { setSpaceLogo } from "@/lib/spaces/logo";
import { PNG } from "@/lib/test/pdf";
import { lookOf } from "./look";
import { accessOf, createRoom, publishRoom, roomById, updateRoomSettings } from "./rooms";
import { cleanTitle, shareDocs, shareNewRoom, shareWholeSpace } from "./simple";

const db = () => getDb();
let w: RoomWorld;
const roomsOf = async () => db().select().from(rooms).where(eq(rooms.organisationId, w.org.id));
const refusedOf = async (pageId: string, picked: string[] = []) => (await shareDocs(db(), w.owner, { picked })).docs.find((d) => d.id === pageId)?.refused ?? null;

beforeEach(async () => {
  w = await seedRoomWorld();
});

describe("sharing documents", () => {
  it("makes the room in the first document's space, of the usual type, with the documents in the order ticked, as a draft", async () => {
    const id = await shareNewRoom(db(), w.owner, { name: "Welcome pack", pageIds: [w.deck, w.doc] });
    const room = (await roomById(db(), id))!;
    expect(room).toMatchObject({ name: "Welcome pack", spaceId: w.space.id, preset: "custom", preparedFor: "Apex Rigging", publishedAt: null });
    const items = await db().select().from(roomItems).where(eq(roomItems.roomId, id)).orderBy(roomItems.position);
    expect(items.map((i) => i.pageId)).toEqual([w.deck, w.doc]);
    // Publishing is the room's own: the same call the Publish dialog makes.
    const link = await publishRoom(db(), w.owner, id, "open", await roomFacts(db(), room));
    expect(link).toContain("/r/");
    expect(accessOf((await roomById(db(), id))!)).toBe("open");
  });

  it("offers a document marked internal or confidential with the picker's reason, and makes no room with one ticked", async () => {
    await classifyPage(db(), { viewer: w.owner, kind: "person" }, w.doc, { audience: "internal" }, "screen");
    await classifyPage(db(), { viewer: w.owner, kind: "person" }, w.deck, { confidential: true }, "screen");
    const [picker] = await findPages(db(), w.owner, { ids: [w.doc] });
    expect(await refusedOf(w.doc)).toBe(picker!.kept);
    expect(await refusedOf(w.doc)).toBe("Marked internal, so it cannot go in a room");
    expect(await refusedOf(w.deck)).toBe("Marked confidential, so it cannot go in a room");
    await expect(shareNewRoom(db(), w.owner, { name: "Leak", pageIds: [w.deckLocked, w.doc] })).rejects.toThrow("Marked internal");
    await expect(shareNewRoom(db(), w.owner, { name: "Leak", pageIds: [w.deck] })).rejects.toThrow("Marked confidential");
    expect(await roomsOf()).toHaveLength(0);
  });

  it("refuses another client's document beside the first one ticked, in the picker's words, and a space that does not let rooms show its pages", async () => {
    const other = await seedSpace(w.org, { kind: "client", name: "Northwind", visibility: "private", members: [[w.owner.id, "manage"]] });
    const theirs = await writeDoc(w.org, other.id, w.owner, "Northwind plan", "# Plan\n\nTheirs.");
    const team = await seedSpace(w.org, { kind: "team", name: "Sales", visibility: "private", members: [[w.owner.id, "manage"]] });
    const internal = await writeDoc(w.org, team.id, w.owner, "Price book", "# Price book\n\nOurs.");
    // Nothing ticked: each client's document could start a room of its own.
    expect(await refusedOf(theirs)).toBeNull();
    // With Apex's document ticked the room is Apex's: Northwind's cannot go in, as the room's picker says.
    const said = (await pickerSpaces(db(), w.owner, { organisationId: w.org.id, spaceId: w.space.id })).find((s) => s.id === other.id)!.refused;
    expect(said).toContain("Northwind");
    expect(await refusedOf(theirs, [w.doc])).toBe(said);
    expect(await refusedOf(internal, [w.doc])).toContain("Rooms cannot show Sales' pages yet");
    await expect(shareNewRoom(db(), w.owner, { name: "Mixed", pageIds: [w.doc, theirs] })).rejects.toThrow("Northwind");
    await expect(shareNewRoom(db(), w.owner, { name: "Mixed", pageIds: [w.doc, internal] })).rejects.toThrow("Rooms cannot show");
    expect(await roomsOf()).toHaveLength(0);
    // The same two documents are what `addItems` refuses in a room made the long way.
    const long = await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "custom", name: "Long way", preparedFor: null });
    await expect(addItems(db(), w.owner, long, [{ pageId: theirs, version: "named" }])).rejects.toThrow();
    await expect(addItems(db(), w.owner, long, [{ pageId: internal, version: "named" }])).rejects.toThrow();
  });

  it("is for people who may make a room: a reader of the space is offered nothing to make one with, and cannot make one", async () => {
    const reader = await seedPerson(w.org);
    const read = await shareDocs(db(), reader, {});
    expect(read.docs.every((d) => d.id !== w.doc)).toBe(true);
    await expect(shareNewRoom(db(), reader, { name: "Not mine", pageIds: [w.doc] })).rejects.toThrow();
    expect(await roomsOf()).toHaveLength(0);
  });

  it("the room it makes refuses what any room refuses: a blocked domain is not invited, and only its managers publish it", async () => {
    const id = await shareNewRoom(db(), w.owner, { name: "Welcome pack", pageIds: [w.doc] });
    const room = (await roomById(db(), id))!;
    const stranger = await seedPerson(w.org);
    await expect(publishRoom(db(), stranger, id, "open", await roomFacts(db(), room))).rejects.toThrow();
    await publishRoom(db(), w.owner, id, "named", await roomFacts(db(), room));
    await updateRoomSettings(db(), w.owner, id, { blockedDomains: "rival.example" });
    await expect(inviteMany(db(), w.owner, id, "spy@rival.example")).rejects.toThrow("blocked");
  });

  it("documents later: the room is made with its name alone, a draft, and publishing waits as it does for any empty room", async () => {
    await expect(shareNewRoom(db(), w.owner, { name: "Later", pageIds: [] })).rejects.toThrow("Tick at least one document");
    const id = await shareNewRoom(db(), w.owner, { name: "Later", pageIds: [], later: true });
    const room = (await roomById(db(), id))!;
    expect(room).toMatchObject({ name: "Later", spaceId: w.space.id, publishedAt: null });
    expect(await db().select().from(roomItems).where(eq(roomItems.roomId, id))).toHaveLength(0);
    await expect(publishRoom(db(), w.owner, id, "open", await roomFacts(db(), room))).rejects.toThrow("Add what the room shows");
    // Not a way round who may make a room.
    await expect(shareNewRoom(db(), await seedPerson(w.org), { name: "Not mine", pageIds: [], later: true })).rejects.toThrow();
  });

  it("a file reads by a clean title in the list and in the room, and nothing stored is renamed", async () => {
    expect(cleanTitle({ title: "The proposal.pdf", kind: "file" })).toEqual({ title: "The proposal", format: "PDF" });
    expect(cleanTitle({ title: "Scoping questions.docx", kind: "file" })).toEqual({ title: "Scoping questions", format: "Word" });
    expect(cleanTitle({ title: "Version 2.0 of the plan", kind: "doc" })).toEqual({ title: "Version 2.0 of the plan", format: null });
    expect((await shareDocs(db(), w.owner, {})).docs.find((d) => d.id === w.deck)).toMatchObject({ title: "deck", format: "PDF" });
    const id = await shareNewRoom(db(), w.owner, { name: "Welcome pack", pageIds: [w.deck, w.doc] });
    const items = await db().select().from(roomItems).where(eq(roomItems.roomId, id)).orderBy(roomItems.position);
    expect(items.map((i) => i.title)).toEqual(["deck", "Working with us"]);
    expect((await findPages(db(), w.owner, { ids: [w.deck] }))[0]!.title).toBe("deck.pdf");
  });

  it("a new room wears its client's logo where the space has one, with the company's colour; without one it stays on the company's brand", async () => {
    await setBrand(db(), await seedPerson(w.org, { role: "admin" }), { name: "Codefox", accent: "#123456", paper: "A4" });
    const plain = (await roomById(db(), await shareNewRoom(db(), w.owner, { name: "No logo", pageIds: [w.doc] })))!;
    expect(plain).toMatchObject({ lookSource: "org", logoType: null });
    await setSpaceLogo(db(), w.owner, w.space.id, PNG);
    const worn = (await roomById(db(), await shareNewRoom(db(), w.owner, { name: "Their logo", pageIds: [w.doc] })))!;
    expect(worn).toMatchObject({ lookSource: "manual", logoType: "image/png", accent: "#123456" });
    const look = await lookOf(db(), worn);
    expect(look.logo).not.toBeNull();
    expect(look.accent?.accent).toBeTruthy();
    // The room made with no documents, and the whole space shared, start the same way.
    expect((await roomById(db(), await shareNewRoom(db(), w.owner, { name: "Later", pageIds: [], later: true })))!.logoType).toBe("image/png");
    const whole = (await roomById(db(), await shareWholeSpace(db(), w.owner, w.space.id, "All of Apex")))!;
    expect(whole).toMatchObject({ name: "All of Apex", keepsUp: true, logoType: "image/png" });
    expect((await db().select().from(roomItems).where(eq(roomItems.roomId, whole.id))).length).toBeGreaterThan(0);
  });
});
