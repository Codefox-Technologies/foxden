/**
 * §17's room list, against the database: what a room serves an invitee is its items' published versions
 * and those versions' own files, and nothing else. Gated items (the gate is shut until WS9 builds it),
 * locked cuts, withdrawn items, versions not yet published, other versions, other rooms, other
 * organisations, and the space's other pages, each through every way out: the item's view, its file, a
 * doc's images, an artifact's frame and media.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, count, eq, like, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, gateAcceptances, inboxNotices, invitees, pages, roomEvents, roomItems, roomPreviews, roomQuestions, rooms, versions, visits } from "@/lib/db/schema";
import { roomActivityReport } from "./visits/report";
import { roomCall } from "./visits/ingest";
import { tokenHash, roomRedirect } from "./aliases";
import { gateScreen } from "./gate/screens";
import { copyLink, previewLink, previewRoomLink, PREVIEW_MINUTES, roomLinkBox } from "./links";
import { listInvitees, newInviteeLink, revokeInvitee } from "./invitees";
import { visitRoom } from "./visitor";
import { createSecretbox } from "@codefox/shared/crypto/secretbox.ts";
import { mailbox } from "@/lib/test/gate";
import { serveFolderFile } from "@/lib/artifacts/folder";
import { serveMedia } from "@/lib/artifacts/media";
import { reportFrame } from "@/lib/artifacts/frames";
import { serveFrame } from "@/lib/artifacts/serve";
import { saveArtifact } from "@/lib/artifacts/write";
import { volumeStore } from "@/lib/files/store";
import { uploadDocImage } from "@/lib/files/upload";
import { PNG_BYTES, seedArtifact } from "@/lib/test/artifacts";
import { chunks, PNG } from "@/lib/test/pdf";
import { asBefore0096, ownBrowser, pdfVersion, type RoomWorld, seedRoomWorld, writeDoc } from "@/lib/test/rooms";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { planMove, moveToSpace } from "@/lib/write/move";
import { pinnedPages } from "@/lib/write/pins";
import { purgeDocText } from "@/lib/write/purge";
import { removeExpiredTrash } from "@/lib/write/trash";
import { write } from "@/lib/write/test-fixtures";
import { itemById, itemBySlug, itemView, liveItems, type ItemView } from "./deliver";
import { roomFrame, roomMayRead } from "./frames";
import { acceptTermsAs } from "./gate/visit";
import { addStep, setItemOpens } from "./gate/manage";
import { answerDownload, answerItemFile } from "./http";
import { invite } from "./invitees";
import { addToRoomView } from "./screens";
import { addFromPage, addItem, removeItem, updateItem } from "./items";
import { publishVersion } from "./publish";
import { createRoom, deleteRoom, deletionSummary, listRooms, makeJoinLink, restoreRoom, roomById, roomFor, roomLinkAgain, roomsForPage, setRoomsMayShow, updateRoomSettings } from "./rooms";
import { gateOptionsFor, openVisit } from "./visitor";
import { roomContent, setRoomKeepsUp } from "./whole";
import { gateView, itemDecision } from "./gate/engine";

// Mail set up (a join link asks a code by email); nothing here runs the lane, so nothing is sent.
vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-rooms-leak-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

let w: RoomWorld;
let roomId: string;
let token: string;

const tokenOf = (link: string) => link.split("/").filter(Boolean).pop()!;
/** Another saved version of a doc, so there is something newer to publish. */
const save2 = (pageId: string) => write({ organisationId: w.org.id, pageId, userId: w.owner.id }, `# Saved again\n\n${pageId}`);

beforeEach(async () => {
  w = await seedRoomWorld({ store });
  roomId = await asBefore0096(await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Apex", preparedFor: null }));
  token = tokenOf((await invite(db(), w.owner, roomId, { name: "Willem de Klerk", email: "willem@apex.test", send: false })).link);
});

async function viewOf(itemId: string): Promise<ItemView> {
  const v = await openVisit(db(), token, await ownBrowser(token));
  if (!v) throw new Error("not open");
  const item = await itemById(db(), v.room, itemId);
  if (!item) throw new Error("no item");
  return itemView(db(), v.room, v.reader, item);
}

const fileOf = async (itemId: string, t = token) => answerItemFile(db(), store, { token: t, cookie: await ownBrowser(t), itemId }, new Request("http://x/"));
const textOf = async (r: Response) => Buffer.from(await r.arrayBuffer()).toString("latin1");
const grant = (pageId: string, versionId: string | null, subjectId: string, organisationId = w.org.id) => ({ organisationId, pageId, versionId, draftHtml: null, audience: { kind: "room" as const, subjectId }, base: "rooms" as const, mode: "scripts" as const, expiresAt: new Date(Date.now() + 60_000) });
const versionId = async (pageId: string, number: number) => (await db().select({ id: versions.id }).from(versions).where(and(eq(versions.pageId, pageId), eq(versions.number, number))))[0]!.id;

describe("gated items and locked cuts", () => {
  it("a gated item with a locked cut serves only the locked cut: its view, its file and its download", async () => {
    const item = await addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest", gated: true, lockedPageId: w.deckLocked, lockedVersion: "latest" });
    const view = await viewOf(item);
    expect(view.state === "open" && view.cut).toBe("locked");
    expect(view.state === "open" && view.page.id).toBe(w.deckLocked);
    const served = await textOf(await fileOf(item));
    expect(served).toContain("the short cut");
    expect(served).not.toContain("page one");
    // A newer locked cut is served only once it is published.
    await pdfVersion(w.owner, w.deckLocked, "deck-locked.pdf", ["SHORT-CUT-V2"], store);
    expect(await textOf(await fileOf(item))).not.toContain("SHORT-CUT-V2");
    await publishVersion(db(), w.owner, item, { version: "latest", locked: { pageId: w.deckLocked, version: "latest" } });
    expect(await textOf(await fileOf(item))).toContain("SHORT-CUT-V2");
  });

  it("a gated item with no locked cut is its title and summary alone: no version, no file, no frame", async () => {
    const doc = await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest", gated: true, summary: "How we work." });
    expect(await viewOf(doc)).toMatchObject({ state: "locked" });
    expect("version" in (await viewOf(doc))).toBe(false);
    const art = await addItem(db(), w.owner, roomId, { pageId: w.artifact, version: "latest", gated: true });
    expect((await viewOf(art)).state).toBe("locked");
    const v = await openVisit(db(), token, await ownBrowser(token));
    expect(await roomFrame(db(), v!.room, v!.reader, (await itemById(db(), v!.room, art))!)).toEqual({ error: expect.any(String) });
    expect(await roomMayRead(db(), grant(w.artifact, await versionId(w.artifact, 1), v!.invitee.id))).toBe(false);
    const deck = await addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest", gated: true });
    expect((await fileOf(deck)).status).toBe(404);
  });

  it("a generator's open cut naming its other cut (version_cuts) goes in gated, with that page as its locked cut", async () => {
    const saved = await seedArtifact(w.owner, w.space.id, { title: "Deck", html: "<h1>Full deck</h1>" }, { store });
    const short = await seedArtifact(w.owner, w.space.id, { title: "Deck, short", html: "<h1>Short deck</h1>" }, { store });
    await db().execute(sql`INSERT INTO version_cuts (organisation_id, version_id, cut, other_cut_page_id) VALUES (${w.org.id}, ${await versionId(saved.pageId, 1)}, 'open', ${short.pageId})`);
    const item = await addItem(db(), w.owner, roomId, { pageId: saved.pageId, version: "latest" });
    const [row] = await db().select().from(roomItems).where(eq(roomItems.id, item));
    expect(row).toMatchObject({ gated: true, lockedPageId: short.pageId });
    expect(await viewOf(item)).toMatchObject({ state: "open", cut: "locked", page: { id: short.pageId } });
  });
});

describe("each item opens after a step of its own (0044)", () => {
  it("an item that opens after step 2 stays shut once step 1 is done: its view, its file, its download and its frame", async () => {
    const terms = await writeDoc(w.org, w.space.id, w.owner, "Terms", "# Terms\n\nKeep it between us.");
    const one = await addStep(db(), w.owner, roomId, "accept-terms", { pageId: terms, version: "", statement: "", askAgain: "on" });
    const two = await addStep(db(), w.owner, roomId, "owner-approval", { approverId: "" });
    const early = await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest", gated: true });
    const deck = await addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest", gated: true });
    const art = await addItem(db(), w.owner, roomId, { pageId: w.artifact, version: "latest", gated: true });
    await updateItem(db(), w.owner, deck, { title: "Deck", summary: "", slug: "deck", aliases: "", downloadAlias: "deck.pdf", downloadName: "Deck.pdf", downloads: true, watermark: false, print: true, gated: true, isHome: false });
    await setItemOpens(db(), w.owner, early, { stepId: one });
    for (const id of [deck, art]) await setItemOpens(db(), w.owner, id, { stepId: two });
    const v = (await openVisit(db(), token, await ownBrowser(token)))!;
    expect((await acceptTermsAs(db(), { room: v.room, invitee: v.invitee, visit: null }, one, { name: v.invitee.name, agreed: true })).ok).toBe(true);
    expect(await viewOf(early)).toMatchObject({ state: "open", cut: "open" });
    expect(await viewOf(deck)).toMatchObject({ state: "locked" });
    expect((await fileOf(deck)).status).toBe(404);
    expect((await answerDownload(db(), store, { token, cookie: await ownBrowser(token), name: "deck.pdf" }, new Request("http://x/"), true)).status).toBe(404);
    expect(await viewOf(art)).toMatchObject({ state: "locked" });
    expect(await roomFrame(db(), v.room, v.reader, (await itemById(db(), v.room, art))!)).toEqual({ error: expect.any(String) });
    expect(await roomMayRead(db(), grant(w.artifact, await versionId(w.artifact, 1), v.invitee.id))).toBe(false);
  });
});

describe("versions not yet published, and other versions", () => {
  it("reviews the version visitors get and refuses a change of room mode, version or audience", async () => {
    const preview = async () => {
      const view = await addToRoomView(db(), w.owner, w.doc);
      if ("error" in view) throw new Error(view.error);
      return { room: view.rooms.find((r) => r.id === roomId)!, version: view.followingVersion };
    };
    const add = (review: string, version: number) => addFromPage(db(), w.owner, roomId, { pageId: w.doc, version }, review);
    const pinned = await preview();
    expect(pinned.room).toMatchObject({ status: "live", access: "named", keepsUp: false, people: ["Willem de Klerk"] });
    await setRoomKeepsUp(db(), w.owner, roomId, true);
    await expect(add(pinned.room.review, 1)).rejects.toThrow("The room changed");
    const following = await preview();
    expect(following.version).toBe(1);
    await save2(w.doc);
    await expect(add(following.room.review, 1)).rejects.toThrow("version this room can show changed");
    await invite(db(), w.owner, roomId, { name: "Another visitor", email: "reader@apex.test", send: false });
    await expect(add(following.room.review, 2)).rejects.toThrow("The room changed");
    const current = await preview();
    expect(current.version).toBe(2);
    expect(await add(current.room.review, current.version!)).toBe("live");
    const items = await liveItems(db(), (await roomById(db(), roomId))!);
    expect(items).toHaveLength(1);
    const seen = await viewOf(items[0]!.id);
    expect(seen.state === "open" && seen.version.number).toBe(current.version);
  });

  it("adds a page to a draft without promising publication", async () => {
    const draft = await createRoom(db(), w.owner, { spaceId: w.space.id, name: "Draft", preset: "deal", preparedFor: null });
    const room = (await roomsForPage(db(), w.owner, w.space.id)).find((r) => r.id === draft)!;
    expect(room.status).toBe("draft");
    expect(await addFromPage(db(), w.owner, draft, { pageId: w.doc, version: 1 }, room.review)).toBe("draft");
    expect((await roomById(db(), draft))!.publishedAt).toBeNull();
  });

  it("a page saved again shows its pinned version until the new one is published; then the new one, marked updated", async () => {
    const item = await addItem(db(), w.owner, roomId, { pageId: w.doc, version: 1 });
    await write({ organisationId: w.org.id, pageId: w.doc, userId: w.owner.id }, "# Working with us\n\nUNPUBLISHED-V2", { baseVersion: 1 });
    const before = await viewOf(item);
    expect(before.state === "open" && before.version.number).toBe(1);
    expect(before.state === "open" && before.version.markdown).not.toContain("UNPUBLISHED-V2");
    await publishVersion(db(), w.owner, item, { version: "latest" });
    const after = await viewOf(item);
    expect(after.state === "open" && after.version.markdown).toContain("UNPUBLISHED-V2");
    await expect(publishVersion(db(), w.owner, item, { version: "latest" })).rejects.toThrow(/already shows/);
  });

  it("a file's newer version is not served until published, and an artifact's newer version's frame and media are refused", async () => {
    const deck = await addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest" });
    await pdfVersion(w.owner, w.deck, "deck.pdf", ["NEWER-DECK"], store);
    expect(await textOf(await fileOf(deck))).not.toContain("NEWER-DECK");

    const BIG = Buffer.concat([PNG_BYTES, Buffer.alloc(300 * 1024, 7)]);
    const LATER = Buffer.concat([PNG_BYTES, Buffer.alloc(300 * 1024, 9)]);
    const saved = await seedArtifact(w.owner, w.space.id, { title: "Deck", html: `<h1>Deck</h1><img src="big.png">`, files: [{ path: "big.png", bytes: BIG }] }, { store });
    const art = await addItem(db(), w.owner, roomId, { pageId: saved.pageId, version: 1 });
    await saveArtifact({ actor: { id: w.owner.id, kind: "person" }, viewer: w.owner, target: { pageId: saved.pageId, baseVersion: 1 }, html: `<h1>Deck v2</h1><img src="big.png"><img src="later.png">`, files: [{ path: "big.png", bytes: BIG }, { path: "later.png", bytes: LATER }], channel: "editor" }, { store });
    const v = (await openVisit(db(), token, await ownBrowser(token)))!;
    const frame = await roomFrame(db(), v.room, v.reader, (await itemById(db(), v.room, art))!);
    if ("error" in frame) throw new Error(frame.error);
    const html = await (await serveFrame(db(), store, frame.token, "rooms", new Request(frame.src, { headers: { "sec-fetch-dest": "iframe" } }))).text();
    expect(html).toContain("Deck");
    expect(html).not.toContain("Deck v2");
    const media = /\/r\/_m\/([A-Za-z0-9_-]{43})\/([0-9a-f]{64})/.exec(html)!;
    const image = (hash: string) => serveMedia(db(), store, media[1]!, hash, "rooms", new Request(`http://localhost${media[0]}`, { headers: { "sec-fetch-dest": "image" } }));
    expect((await image(media[2]!)).status).toBe(200);
    const later = (await db().execute(sql`SELECT a.blob_hash FROM artifact_assets a JOIN versions v ON v.id = a.version_id WHERE v.page_id = ${saved.pageId} AND v.number = 2 AND a.path = 'later.png'`)) as unknown as Array<{ blob_hash: string }>;
    expect((await image(later[0]!.blob_hash)).status).toBe(404);
    expect(await roomMayRead(db(), grant(saved.pageId, await versionId(saved.pageId, 2), v.invitee.id))).toBe(false);
    // Published over, the old version's media stop at the next request.
    await publishVersion(db(), w.owner, art, { version: 2 });
    expect((await image(media[2]!)).status).toBe(404);
  });

  it("a doc's images are its served version's own: one only a later version shows is a 404", async () => {
    const pageId = await writeDoc(w.org, w.space.id, w.owner, "Illustrated", "# Draft");
    const a = await uploadDocImage({ actor: { id: w.owner.id, kind: "person" }, organisationId: w.org.id, pageId, body: chunks(PNG) }, { store });
    const b = await uploadDocImage({ actor: { id: w.owner.id, kind: "person" }, organisationId: w.org.id, pageId, body: chunks(Buffer.concat([PNG, Buffer.from("later")])) }, { store });
    if (!a.ok || !b.ok) throw new Error("upload");
    await write({ organisationId: w.org.id, pageId, userId: w.owner.id }, `# Two\n\n![a](${a.url})`, { baseVersion: 1 });
    await write({ organisationId: w.org.id, pageId, userId: w.owner.id }, `# Three\n\n![a](${a.url}) ![b](${b.url})`, { baseVersion: 2 });
    const item = await addItem(db(), w.owner, roomId, { pageId, version: 2 });
    const view = await viewOf(item);
    if (view.state !== "open") throw new Error(view.state);
    expect(view.version.hashes.has(a.hash)).toBe(true);
    expect(view.version.hashes.has(b.hash)).toBe(false);
  });
});

describe("a visitor's report that an interactive page tried to leave its frame", () => {
  it("is written down once and tells the room's owner once, and the page runs its scripts for everyone as before", async () => {
    const art = await addItem(db(), w.owner, roomId, { pageId: w.artifact, version: "latest" });
    const zia = tokenOf((await invite(db(), w.owner, roomId, { name: "Zia Mokoena", email: "zia@apex.test", send: false })).link);
    /** A frame of the item, served to whoever holds `t`, as their browser would then report it. */
    const servedTo = async (t: string) => {
      const v = (await openVisit(db(), t, await ownBrowser(t)))!;
      const frame = await roomFrame(db(), v.room, v.reader, (await itemById(db(), v.room, art))!);
      if ("error" in frame) throw new Error(frame.error);
      await serveFrame(db(), store, frame.token, "rooms", new Request(frame.src, { headers: { "sec-fetch-dest": "iframe" } }));
      return frame;
    };
    const notes = () => db().select().from(inboxNotices).where(and(eq(inboxNotices.userId, w.owner.id), like(inboxNotices.title, "% may have tried to leave its frame")));
    const first = await servedTo(token);
    expect(first.mode).toBe("scripts");
    expect(await reportFrame(db(), first.token, null)).toBe(false);
    // The same visitor again, and another visitor: one row each, and the owner is told once for the version.
    expect(await reportFrame(db(), (await servedTo(token)).token, null)).toBe(false);
    expect(await reportFrame(db(), (await servedTo(zia)).token, null)).toBe(false);
    const rows = await db().select().from(audit).where(and(eq(audit.action, "artifact.frame_reported"), eq(audit.subjectId, w.artifact)));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.actorId === null && r.detail.audience === "room" && r.detail.flagged === false)).toBe(true);
    const told = await notes();
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ userId: w.owner.id, topic: "other", href: `/rooms/${roomId}` });
    // Nothing changed for anyone: the next frame, for either visitor, still runs its scripts.
    expect((await servedTo(zia)).mode).toBe("scripts");
    expect((await servedTo(token)).mode).toBe("scripts");
  });
});

describe("withdrawn items", () => {
  it("a removed item is not served at all, and a flagged version reads withdrawn from then on", async () => {
    const doc = await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    await db().update(versions).set({ credentialFlagged: true }).where(eq(versions.pageId, w.doc));
    expect((await viewOf(doc)).state).toBe("withdrawn");
    const deck = await addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest" });
    await removeItem(db(), w.owner, deck);
    expect((await fileOf(deck)).status).toBe(404);
    const v = (await openVisit(db(), token, await ownBrowser(token)))!;
    expect((await liveItems(db(), v.room)).map((i) => i.id)).not.toContain(deck);
  });

  it("a move lists the room among what it withdraws, then withdraws the item; the trash keeps a pinned page", async () => {
    const doc = await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    const mover = { ...w.owner, kind: "person" as const };
    const plan = await planMove(mover, w.doc);
    expect(plan!.shares).toContainEqual({ pageId: w.doc, kind: "room", label: 'The room "Apex" (withdrawn from it)' });
    const other = (await seedSpace(w.org, { name: "Elsewhere", members: [[w.owner.id, "manage"]] })).id;
    expect(await moveToSpace({ person: mover, pageId: w.doc, spaceId: other, withHistory: true, waitMs: 0 })).toMatchObject({ ok: true });
    expect((await viewOf(doc)).state).toBe("withdrawn");
    expect((await db().select({ why: roomItems.withdrawnWhy }).from(roomItems).where(eq(roomItems.id, doc)))[0]!.why).toBe("moved");

    const deck = await addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest" });
    expect(await pinnedPages(db(), [w.deck])).toEqual([w.deck]);
    await db().update(pages).set({ trashedAt: new Date(Date.now() - 40 * 86_400_000) }).where(eq(pages.id, w.deck));
    expect((await viewOf(deck)).state).toBe("withdrawn");
    expect((await removeExpiredTrash(db())).removed).not.toContain(w.deck);
    await db().update(pages).set({ trashedAt: null }).where(eq(pages.id, w.deck));
    expect((await viewOf(deck)).state).toBe("open");
  });

  it("a purge withdraws an item whose cut it touched, at once", async () => {
    const pageId = await writeDoc(w.org, w.space.id, w.owner, "Plan", "# Plan\n\nAcme acquisition codename Bluebird");
    const item = await addItem(db(), w.owner, roomId, { pageId, version: 1 });
    const admin = await seedPerson(w.org, { role: "admin" });
    expect(await purgeDocText({ actorId: admin.id, organisationId: w.org.id, pageId, text: "codename Bluebird", versions: [1], reason: "legal request" })).toMatchObject({ ok: true });
    expect((await viewOf(item)).state).toBe("withdrawn");
    expect((await db().select({ why: roomItems.withdrawnWhy }).from(roomItems).where(eq(roomItems.id, item)))[0]!.why).toBe("purged");
  });
});

describe("other rooms, other organisations, and the space's other pages", () => {
  it("an invitee reaches only their own room's items: another room's item, page or artifact is a 404 and a refused frame", async () => {
    const otherRoom = await asBefore0096(await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "custom", name: "Board", preparedFor: null }));
    const theirs = await addItem(db(), w.owner, otherRoom, { pageId: w.deck, version: "latest" });
    const art = await addItem(db(), w.owner, otherRoom, { pageId: w.artifact, version: "latest" });
    expect((await fileOf(theirs)).status).toBe(404);
    const v = (await openVisit(db(), token, await ownBrowser(token)))!;
    expect(await itemById(db(), v.room, art)).toBeNull();
    expect(await roomMayRead(db(), grant(w.artifact, await versionId(w.artifact, 1), v.invitee.id))).toBe(false);
    // The same artifact, published to the invitee's own room: now their frame may read it.
    await addItem(db(), w.owner, roomId, { pageId: w.artifact, version: "latest" });
    expect(await roomMayRead(db(), grant(w.artifact, await versionId(w.artifact, 1), v.invitee.id))).toBe(true);
    // Never on the app's origin, never for another organisation.
    expect(await roomMayRead(db(), { ...grant(w.artifact, await versionId(w.artifact, 1), v.invitee.id), base: "app" })).toBe(false);
    expect(await roomMayRead(db(), grant(w.artifact, await versionId(w.artifact, 1), v.invitee.id, "org_other_test"))).toBe(false);
  });

  it("no one adds another organisation's page, a page they cannot read, or a page from a space that does not let rooms show it", async () => {
    const elsewhere = await seedRoomWorld({ store, spaceName: "Someone else" });
    await expect(addItem(db(), w.owner, roomId, { pageId: elsewhere.doc, version: "latest" })).rejects.toThrow(/does not exist/);
    const house = await seedSpace(w.org, { name: "House documents", members: [[w.owner.id, "manage"]] });
    const security = await writeDoc(w.org, house.id, w.owner, "Security", "# Security");
    await expect(addItem(db(), w.owner, roomId, { pageId: security, version: "latest" })).rejects.toThrow(/does not/);
    await setRoomsMayShow(db(), w.owner, house.id, true);
    const item = await addItem(db(), w.owner, roomId, { pageId: security, version: "latest" });
    expect((await viewOf(item)).state).toBe("open");
    // Switched off again, each view asks again: it reads withdrawn.
    await setRoomsMayShow(db(), w.owner, house.id, false);
    expect((await viewOf(item)).state).toBe("withdrawn");
    const stranger = await seedPerson(w.org, { name: "Nadia Nobody" });
    await expect(setRoomsMayShow(db(), stranger, house.id, true)).rejects.toThrow();
  });

  it("another party's page goes in by no path: one page added, the cut shown while locked, a version published again, and no room is offered for it", async () => {
    // Another client's space, whose managers let rooms show its pages: that is for that client's own rooms.
    const globex = await seedSpace(w.org, { kind: "client", name: "Globex", visibility: "private", members: [[w.owner.id, "manage"]] });
    await setRoomsMayShow(db(), w.owner, globex.id, true);
    const theirs = await writeDoc(w.org, globex.id, w.owner, "Globex pricing", "# Globex pricing\n\nGLOBEX-ONLY");
    const theirsShort = await writeDoc(w.org, globex.id, w.owner, "Globex summary", "# Globex summary\n\nGLOBEX-SHORT");
    const refused = /it cannot go in another party's room/;
    // One page, from the page's own menu (`addItem`, which the screen's action and its MCP tool call).
    await expect(addItem(db(), w.owner, roomId, { pageId: theirs, version: "latest" })).rejects.toThrow(refused);
    // As the cut shown while one of the room's own items is locked: when the item is added, and when a version is published.
    await expect(addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest", gated: true, lockedPageId: theirsShort, lockedVersion: "latest" })).rejects.toThrow(refused);
    const own = await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest", gated: true });
    await expect(publishVersion(db(), w.owner, own, { version: "latest", locked: { pageId: theirsShort, version: "latest" } })).rejects.toThrow(refused);
    const items = await db().select().from(roomItems).where(eq(roomItems.roomId, roomId));
    expect(items.map((i) => [i.pageId, i.lockedPageId])).toEqual([[w.doc, null]]);
    // An item of theirs that is already in a room (put there before this rule) takes no new version either.
    await db().insert(roomItems).values({ ...items[0]!, id: `rit_theirs_${roomId.slice(-8)}`, pageId: theirs, slug: "globex-pricing", title: "Globex pricing", position: 9 });
    await expect(publishVersion(db(), w.owner, `rit_theirs_${roomId.slice(-8)}`, { version: "latest" })).rejects.toThrow(refused);
    // Nor is it served: a pinned room asks whose page it is at every view, as a room that keeps up does. Its
    // managers are told why, and the room's own pages show as ever.
    const [theirVersion] = await db().select({ id: versions.id }).from(versions).where(eq(versions.pageId, theirs));
    await db().update(roomItems).set({ versionId: theirVersion!.id, gated: false }).where(eq(roomItems.id, `rit_theirs_${roomId.slice(-8)}`));
    expect((await viewOf(`rit_theirs_${roomId.slice(-8)}`)).state).toBe("withdrawn");
    expect((await fileOf(`rit_theirs_${roomId.slice(-8)}`)).status).toBe(404);
    const ownOpen = await addItem(db(), w.owner, roomId, { pageId: w.artifact, version: "latest" });
    expect((await viewOf(ownOpen)).state).toBe("open");
    const content = await roomContent(db(), w.owner, (await roomById(db(), roomId))!);
    expect(content.keepsUp).toBe(false);
    expect(content.held).toEqual([expect.objectContaining({ itemId: `rit_theirs_${roomId.slice(-8)}`, pageId: theirs, why: "Its space is another client's, so its pages are for that client's own rooms." })]);
    await removeItem(db(), w.owner, ownOpen);
    await db().delete(roomItems).where(eq(roomItems.id, `rit_theirs_${roomId.slice(-8)}`));
    // And an item whose locked cut is theirs from before: publishing its own page again does not carry theirs along unasked.
    await db().update(roomItems).set({ lockedPageId: theirsShort }).where(eq(roomItems.id, own));
    await save2(w.doc);
    await expect(publishVersion(db(), w.owner, own, { version: "latest" })).rejects.toThrow(/is in another party's space/);
    await expect(publishVersion(db(), w.owner, own, { version: "latest", locked: null })).resolves.toBeTruthy();
    // The page's own menu offers Globex's rooms for it, and no other room.
    const globexRoom = await createRoom(db(), w.owner, { spaceId: globex.id, preset: "custom", name: "Globex room", preparedFor: null });
    expect((await roomsForPage(db(), w.owner, globex.id)).map((r) => r.id)).toEqual([globexRoom]);
    expect((await roomsForPage(db(), w.owner, w.space.id)).map((r) => r.id)).toContain(roomId);
    // In its own party's room it goes in as ever.
    await expect(addItem(db(), w.owner, globexRoom, { pageId: theirs, version: "latest", gated: true, lockedPageId: theirsShort, lockedVersion: "latest" })).resolves.toBeTruthy();
  });

  it("the space's other pages are not reachable through the room, and the client's internal material cannot go in", async () => {
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    const v = (await openVisit(db(), token, await ownBrowser(token)))!;
    // The deck is in the space but not in the room: no item names it, no frame grant reaches the artifact.
    expect((await liveItems(db(), v.room)).map((i) => i.pageId)).toEqual([w.doc]);
    expect(await roomMayRead(db(), grant(w.artifact, await versionId(w.artifact, 1), v.invitee.id))).toBe(false);
    // Marked internal (0059's column; an import writes it beside client_meta).
    await db().update(pages).set({ clientMeta: { audience: "internal" }, audience: "internal" }).where(eq(pages.id, w.deck));
    await expect(addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest" })).rejects.toThrow(/internal/);
    // An item whose page becomes internal after it was published reads withdrawn.
    const [doc] = await db().select().from(roomItems).where(eq(roomItems.pageId, w.doc));
    await db().update(pages).set({ clientMeta: { confidential: true }, confidential: true }).where(eq(pages.id, w.doc));
    expect((await viewOf(doc!.id)).state).toBe("withdrawn");
  });

  it("only the owner and the space's managers change a room; an editor sees it; a reader of the space does not", async () => {
    const editor = await seedPerson(w.org, { name: "Eddie Editor" });
    const reader = await seedPerson(w.org, { name: "Rita Reader" });
    const { spaceMembers } = await import("@/lib/db/schema");
    await db().insert(spaceMembers).values([{ organisationId: w.org.id, spaceId: w.space.id, userId: editor.id, spaceRight: "edit" }, { organisationId: w.org.id, spaceId: w.space.id, userId: reader.id, spaceRight: "read" }]);
    const { roomFor } = await import("./rooms");
    expect(await roomFor(db(), editor, roomId)).toMatchObject({ manage: false });
    expect(await roomFor(db(), reader, roomId)).toBeNull();
    await expect(addItem(db(), editor, roomId, { pageId: w.doc, version: "latest" })).rejects.toThrow(/owner/);
    const otherOrg = await seedOrg();
    const outsider = await seedPerson(otherOrg, { role: "admin" });
    expect(await roomFor(db(), outsider, roomId)).toBeNull();
    expect((await roomById(db(), roomId))?.organisationId).toBe(w.org.id);
  });
});

describe("an address that names nothing in the room", () => {
  it("is one answer to a visitor who may open the room, whatever it was: mistyped, taken out, or another room's own address", async () => {
    const mine = await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    const gone = await addItem(db(), w.owner, roomId, { pageId: w.artifact, version: "latest" });
    const other = await asBefore0096(await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "custom", name: "Board", preparedFor: null }));
    const theirs = await addItem(db(), w.owner, other, { pageId: w.deck, version: "latest", title: "Board deck" });
    const slugOf = async (id: string) => (await db().select({ slug: roomItems.slug }).from(roomItems).where(eq(roomItems.id, id)))[0]!.slug;
    const [goneSlug, theirSlug] = [await slugOf(gone), await slugOf(theirs)];
    await removeItem(db(), w.owner, gone);
    const v = (await openVisit(db(), token, await ownBrowser(token)))!;
    // What the visitor's page asks (app/(outside)/r/[token]/doc/[slug]): each of these is nothing, the same nothing,
    // so the page says "not in this room" for all three and nothing of what is elsewhere.
    expect(await itemBySlug(db(), v.room, await slugOf(mine))).toMatchObject({ id: mine });
    for (const slug of ["no-such-page", goneSlug, theirSlug]) expect(await itemBySlug(db(), v.room, slug), slug).toBeNull();
    // The other room's item is at its address in its own room, so the answer above is about this room alone.
    expect(await itemBySlug(db(), (await roomById(db(), other))!, theirSlug)).toMatchObject({ id: theirs });
  });
});

describe("an item's names", () => {
  it("are unique in the room: no two items answer at one address", async () => {
    const a = await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest", title: "Working with us" });
    const b = await addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest", title: "Working with us" });
    const [ra, rb] = await Promise.all([a, b].map(async (id) => (await db().select().from(roomItems).where(eq(roomItems.id, id)))[0]!));
    expect(ra!.slug).toBe("working-with-us");
    expect(rb!.slug).toBe("working-with-us-2");
    const base = { title: "Deck", summary: "", aliases: "", downloadAlias: "", downloadName: "", downloads: true, watermark: false, print: true, gated: false, isHome: false };
    await expect(updateItem(db(), w.owner, b, { ...base, slug: "working-with-us" })).rejects.toThrow(/already answers/);
    await expect(updateItem(db(), w.owner, b, { ...base, slug: "deck", aliases: "working-with-us" })).rejects.toThrow(/already answers/);
  });
});

const call = async (c: "open" | "beat" | "ask", t: string, body: Record<string, unknown> = {}) =>
  roomCall(db(), c, { token: t, cookie: await ownBrowser(t), contentType: "application/json", body: JSON.stringify(body), userAgent: "Mozilla/5.0 Safari/605.1.15" });
const tokenOfLink = (link: string) => new URL(link).pathname.split("/").filter(Boolean).pop()!;
const settingsFor = (over: Partial<Parameters<typeof updateRoomSettings>[3]> = {}) => ({ name: "Apex", preparedFor: "", contactEmail: "", expiresOn: "", verifyEveryVisit: false, allowedDomains: "apex.test", blockedDomains: "", selfInvite: true, retentionDays: "", ...over });

describe("a deleted room (0044)", () => {
  it("is a 404 on every route, its old addresses, join link and preview included, and nothing about it is sent; restored, every link answers again", async () => {
    const doc = await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    const deck = await addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest" });
    await addItem(db(), w.owner, roomId, { pageId: w.artifact, version: "latest" });
    await updateItem(db(), w.owner, deck, { title: "Deck", summary: "", slug: "deck", aliases: "the-deck", downloadAlias: "deck.pdf", downloadName: "Deck.pdf", downloads: true, watermark: false, print: true, gated: false, isHome: false });
    await updateRoomSettings(db(), w.owner, roomId, settingsFor());
    const join = tokenOfLink(await makeJoinLink(db(), w.owner, roomId));
    const v = (await openVisit(db(), token, await ownBrowser(token)))!;
    const preview = tokenOfLink((await previewLink(db(), w.owner, v.invitee.id)).link);
    await call("open", token, { item: doc });
    expect(await deletionSummary(db(), w.owner, roomId)).toEqual({ people: ["Willem de Klerk"], visits: 1 });
    const kept = async () => ({
      visits: (await db().select({ n: count() }).from(visits).where(eq(visits.roomId, roomId)))[0]!.n,
      events: (await db().select({ n: count() }).from(roomEvents).where(eq(roomEvents.roomId, roomId)))[0]!.n,
    });
    const before = await kept();

    await deleteRoom(db(), w.owner, roomId);
    for (const t of [token, join, preview]) expect((await visitRoom(db(), t, await ownBrowser(t))).step, t).toBe("gone");
    expect(await openVisit(db(), token, await ownBrowser(token))).toBeNull();
    expect(await call("open", token, { item: doc })).toMatchObject({ status: 404 });
    expect((await fileOf(deck)).status).toBe(404);
    expect((await answerDownload(db(), store, { token, cookie: await ownBrowser(token), name: "deck.pdf" }, new Request("http://x/"), true)).status).toBe(404);
    // A frame already minted is refused at its next request: the frame and media routes ask again.
    expect(await roomMayRead(db(), grant(w.artifact, await versionId(w.artifact, 1), v.invitee.id))).toBe(false);
    // An old address, and a link without its slash: no redirect, so the 404 is the unknown link's own.
    expect(await roomRedirect(db(), `/r/${token}/doc/the-deck`, "")).toBeNull();
    expect(await roomRedirect(db(), `/r/${token}`, "")).toBeNull();
    expect(await roomRedirect(db(), `/r/${join}`, "")).toBeNull();
    // Gone from the owner's screens and MCP, which answer as for no room; its history stays.
    expect(await roomFor(db(), w.owner, roomId)).toBeNull();
    expect((await listRooms(db(), w.owner)).map((r) => r.id)).not.toContain(roomId);
    expect((await listRooms(db(), w.owner, { deleted: true })).map((r) => r.id)).toEqual([roomId]);
    expect((await roomActivityReport(db(), { ...w.owner, role: "member", kind: "person" }, { room: roomId, limit: 10, offset: 0 })).rooms).toEqual([]);
    await expect(addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" })).rejects.toThrow();
    await expect(previewLink(db(), w.owner, v.invitee.id)).rejects.toThrow();
    expect(await kept()).toEqual(before);

    await restoreRoom(db(), w.owner, roomId);
    expect((await visitRoom(db(), token, await ownBrowser(token))).step).toBe("open");
    expect((await visitRoom(db(), join, await ownBrowser(join))).step).toBe("join");
    expect(await roomRedirect(db(), `/r/${token}/doc/the-deck`, "")).toBe(`/r/${token}/doc/deck`);
    expect((await fileOf(deck)).status).toBe(200);
    expect(await roomMayRead(db(), grant(w.artifact, await versionId(w.artifact, 1), v.invitee.id))).toBe(true);
  });

  it("sends nothing queued before it was deleted: an invitation waiting in the lane stays unsent", async () => {
    const box = await mailbox();
    try {
      await invite(db(), w.owner, roomId, { name: "Zia Naidoo", email: "zia@apex.test", send: true });
      await deleteRoom(db(), w.owner, roomId);
      await box.deliver();
      expect(box.last("zia@apex.test")).toBeUndefined();
    } finally {
      await box.close();
    }
  });
});

describe("a preview (0044)", () => {
  it("shows the room as its invitee sees it, records nothing anywhere, and ends after 30 minutes", async () => {
    const doc = await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    const deck = await addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest" });
    await updateItem(db(), w.owner, deck, { title: "Deck", summary: "", slug: "deck", aliases: "", downloadAlias: "deck.pdf", downloadName: "Deck.pdf", downloads: true, watermark: false, print: true, gated: false, isHome: false });
    const terms = await writeDoc(w.org, w.space.id, w.owner, "Terms", "# Terms\n\nKeep it between us.");
    const step = await addStep(db(), w.owner, roomId, "accept-terms", { pageId: terms, version: "", statement: "", askAgain: "on" });
    // A room that asks a code on every visit: a preview asks none, since its manager cannot receive Willem's.
    await updateRoomSettings(db(), w.owner, roomId, settingsFor({ verifyEveryVisit: true, selfInvite: false, allowedDomains: "" }));
    const willem = (await db().select().from(invitees).where(eq(invitees.roomId, roomId)))[0]!;
    const made = await previewLink(db(), w.owner, willem.id);
    expect(made.expiresAt.getTime() - Date.now()).toBeGreaterThan((PREVIEW_MINUTES - 1) * 60_000);
    const p = tokenOfLink(made.link);
    expect(p).toHaveLength(43);
    expect((await db().select().from(roomPreviews).where(eq(roomPreviews.tokenHash, tokenHash(p))))[0]).toMatchObject({ roomId, inviteeId: willem.id, viewerId: w.owner.id });
    const pv = await visitRoom(db(), p, await ownBrowser(p));
    expect(pv).toMatchObject({ step: "open", invitee: { id: willem.id }, reader: { id: willem.id, email: willem.email }, preview: { expiresAt: made.expiresAt } });
    expect((await visitRoom(db(), token, undefined)).step).toBe("verify");
    if (pv.step !== "open") throw new Error(pv.step);
    expect((await itemView(db(), pv.room, pv.reader, (await itemById(db(), pv.room, doc))!)).state).toBe("open");

    const recorded = async () => ({
      visits: (await db().select({ n: count() }).from(visits).where(eq(visits.roomId, roomId)))[0]!.n,
      events: (await db().select({ n: count() }).from(roomEvents).where(eq(roomEvents.roomId, roomId)))[0]!.n,
      questions: (await db().select({ n: count() }).from(roomQuestions).where(eq(roomQuestions.roomId, roomId)))[0]!.n,
      acceptances: (await db().select({ n: count() }).from(gateAcceptances).where(eq(gateAcceptances.roomId, roomId)))[0]!.n,
      seen: (await db().select({ first: invitees.firstSeenAt, last: invitees.lastSeenAt }).from(invitees).where(eq(invitees.id, willem.id)))[0],
    });
    const before = await recorded();
    // The tracking calls, a question, a download, a file and a step of the gate.
    for (const c of ["open", "beat", "ask"] as const) expect(await call(c, p, { item: doc, body: "Is this recorded?", active: 15 }), c).toMatchObject({ status: 403 });
    expect((await answerDownload(db(), store, { token: p, cookie: await ownBrowser(p), name: "deck.pdf" }, new Request("http://x/"), true)).status).toBe(200);
    expect((await answerItemFile(db(), store, { token: p, cookie: await ownBrowser(p), itemId: deck }, new Request("http://x/?download=1"))).status).toBe(200);
    expect(await acceptTermsAs(db(), { room: pv.room, invitee: pv.invitee, visit: null, preview: pv.preview }, step, { name: "Willem de Klerk", agreed: true })).toEqual({ ok: false, message: expect.any(String) });
    expect(await recorded()).toEqual(before);

    // Only the room's managers make one; a revoked invitee's is gone at once; past its half hour it is gone.
    const editor = await seedPerson(w.org, { name: "Eddie Editor" });
    await expect(previewLink(db(), editor, willem.id)).rejects.toThrow();
    // Past it, the link says the preview has ended (Bastian), naming nothing of the room; a day on, a new
    // preview clears it, and it is the 404 that says nothing.
    const ended = await visitRoom(db(), p, await ownBrowser(p), new Date(made.expiresAt.getTime() + 1));
    expect(ended).toEqual({ step: "gone", ended: true });
    await previewLink(db(), w.owner, willem.id, new Date(made.expiresAt.getTime() + 86_400_000 + 1));
    expect(await visitRoom(db(), p, await ownBrowser(p), new Date(made.expiresAt.getTime() + 86_400_000 + 2))).toEqual({ step: "gone" });
    await revokeInvitee(db(), w.owner, willem.id);
    expect((await visitRoom(db(), p, await ownBrowser(p))).step).toBe("gone");
  });
});

describe("a room previewed as a visitor (0046)", () => {
  it("needs nobody in the room, shows a newcomer's gate with every locked item shut, records nothing, and ends", async () => {
    await revokeInvitee(db(), w.owner, (await db().select().from(invitees).where(eq(invitees.roomId, roomId)))[0]!.id);
    const doc = await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    const deck = await addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest" });
    await updateItem(db(), w.owner, deck, { title: "Deck", summary: "", slug: "deck", aliases: "", downloadAlias: "deck.pdf", downloadName: "Deck.pdf", downloads: true, watermark: false, print: true, gated: true, isHome: false });
    const terms = await writeDoc(w.org, w.space.id, w.owner, "Terms", "# Terms\n\nKeep it between us.");
    const step = await addStep(db(), w.owner, roomId, "accept-terms", { pageId: terms, version: "", statement: "", askAgain: "on" });
    await setItemOpens(db(), w.owner, deck, { stepId: step });

    const made = await previewRoomLink(db(), w.owner, roomId);
    const p = tokenOfLink(made.link);
    expect(p).toHaveLength(43);
    expect((await db().select().from(roomPreviews).where(eq(roomPreviews.tokenHash, tokenHash(p))))[0]).toMatchObject({ roomId, inviteeId: null, viewerId: w.owner.id });
    const pv = await visitRoom(db(), p, await ownBrowser(p));
    if (pv.step !== "open") throw new Error(pv.step);
    expect(pv.preview).toEqual({ expiresAt: made.expiresAt, as: null });
    expect(pv.invitee).toMatchObject({ name: "", email: "", roomId });

    // A newcomer's gate: the step still to take, and the deck shut behind it, on the page and at its file.
    const gate = await gateView(db(), pv.room, pv.invitee.id, gateOptionsFor(pv));
    expect(gate.current?.step.id).toBe(step);
    expect(itemDecision(gate, { opensAfterStepId: step }).open).toBe(false);
    expect((await itemView(db(), pv.room, pv.reader, (await itemById(db(), pv.room, doc))!)).state).toBe("open");
    expect((await answerItemFile(db(), store, { token: p, cookie: await ownBrowser(p), itemId: deck }, new Request("http://x/?download=1"))).status).not.toBe(200);

    const recorded = async () => ({
      people: (await db().select({ n: count() }).from(invitees).where(eq(invitees.roomId, roomId)))[0]!.n,
      visits: (await db().select({ n: count() }).from(visits).where(eq(visits.roomId, roomId)))[0]!.n,
      events: (await db().select({ n: count() }).from(roomEvents).where(eq(roomEvents.roomId, roomId)))[0]!.n,
      questions: (await db().select({ n: count() }).from(roomQuestions).where(eq(roomQuestions.roomId, roomId)))[0]!.n,
      acceptances: (await db().select({ n: count() }).from(gateAcceptances).where(eq(gateAcceptances.roomId, roomId)))[0]!.n,
    });
    const before = await recorded();
    for (const c of ["open", "beat", "ask"] as const) expect(await call(c, p, { item: doc, body: "Is this recorded?", active: 15 }), c).toMatchObject({ status: 403 });
    expect(await acceptTermsAs(db(), { room: pv.room, invitee: pv.invitee, visit: null, preview: pv.preview }, step, { name: "Anyone", agreed: true })).toEqual({ ok: false, message: expect.any(String) });
    expect(await recorded()).toEqual(before);

    // Only the room's managers make one; past its half hour, or once the room is deleted, it is gone.
    const editor = await seedPerson(w.org, { name: "Eddie Editor" });
    await expect(previewRoomLink(db(), editor, roomId)).rejects.toThrow();
    expect((await visitRoom(db(), p, await ownBrowser(p), new Date(made.expiresAt.getTime() + 1))).step).toBe("gone");
    await deleteRoom(db(), w.owner, roomId);
    expect((await visitRoom(db(), p, await ownBrowser(p))).step).toBe("gone");
  });
});

describe("an interactive page in a visitor's preview (9 Nov 2026)", () => {
  it("is drawn in the preview, a held room's included, and stops with the preview", async () => {
    const room = await asBefore0096(await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "custom", name: "Before we meet", preparedFor: null }));
    const saved = await seedArtifact(w.owner, w.space.id, { title: "Pitch", html: "<h1>Our pitch</h1>", files: [{ path: "media/dot.png", bytes: PNG_BYTES }] }, { store });
    const item = await addItem(db(), w.owner, room, { pageId: saved.pageId, version: 1 });
    await db().update(rooms).set({ held: true, preparedBy: w.owner.id, preparedAs: "draft" }).where(eq(rooms.id, room));
    const made = await previewRoomLink(db(), w.owner, room);
    const pv = await visitRoom(db(), tokenOfLink(made.link), await ownBrowser(tokenOfLink(made.link)));
    if (pv.step !== "open") throw new Error(pv.step);
    const frame = await roomFrame(db(), pv.room, pv.reader, (await itemById(db(), pv.room, item))!);
    if ("error" in frame) throw new Error(frame.error);
    const served = await serveFrame(db(), store, frame.token, "rooms", new Request(frame.src, { headers: { "sec-fetch-dest": "iframe" } }), new Date(), true);
    expect(served.status).toBe(200);
    expect(await served.text()).toContain("Our pitch");
    // A picture its script names by path answers from its own folder (folder.ts), while the preview lasts.
    const named = () => serveFolderFile(db(), store, frame.token, ["media", "dot.png"], "rooms", new Request(`http://localhost/r/_f/${frame.token}/media/dot.png`, { headers: { "sec-fetch-dest": "image" } }));
    expect((await named()).status).toBe(200);

    const v1 = await versionId(saved.pageId, 1);
    expect(await roomMayRead(db(), grant(saved.pageId, v1, pv.invitee.id))).toBe(true);
    // A reader id no live preview carries reads nothing, nor one of another organisation's.
    expect(await roomMayRead(db(), grant(saved.pageId, v1, "visitor-0000000000000000"))).toBe(false);
    expect(await roomMayRead(db(), grant(saved.pageId, v1, `${pv.invitee.id}' OR '1'='1`))).toBe(false);
    const other = await seedOrg();
    expect(await roomMayRead(db(), grant(saved.pageId, v1, pv.invitee.id, other.id))).toBe(false);
    // Past its half hour, the preview's frame reads nothing.
    await db().update(roomPreviews).set({ createdAt: new Date(Date.now() - 2 * 3_600_000), expiresAt: new Date(Date.now() - 3_600_000) }).where(eq(roomPreviews.roomId, room));
    expect(await roomMayRead(db(), grant(saved.pageId, v1, pv.invitee.id))).toBe(false);
    expect((await named()).status).toBe(404);
  });
});

describe("a link's sealed token (0044)", () => {
  it("copies again for the room's managers only, and never appears in their screens' data, MCP or a log", async () => {
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" "))));
    try {
      await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
      const willem = (await db().select().from(invitees).where(eq(invitees.roomId, roomId)))[0]!;
      expect(roomLinkBox.decryptSecret(willem.tokenSealed!)).toBe(token);
      expect(await copyLink(db(), w.owner, willem.id)).toEqual({ ok: true, link: expect.stringContaining(`/r/${token}/`) });
      expect((await db().select({ at: invitees.linkCopiedAt }).from(invitees).where(eq(invitees.id, willem.id)))[0]!.at).not.toBeNull();
      const editor = await seedPerson(w.org, { name: "Eddie Editor" });
      await expect(copyLink(db(), editor, willem.id)).rejects.toThrow();
      // Made again: the new link copies, the old one is gone.
      const again = tokenOfLink((await newInviteeLink(db(), w.owner, willem.id, { send: false })).link);
      expect(await copyLink(db(), w.owner, willem.id)).toEqual({ ok: true, link: expect.stringContaining(`/r/${again}/`) });
      // A link from before 0044 has nothing sealed; one sealed under a secret since rotated cannot be opened.
      await db().update(invitees).set({ tokenSealed: null }).where(eq(invitees.id, willem.id));
      expect(await copyLink(db(), w.owner, willem.id)).toMatchObject({ ok: false, why: "made-before" });
      const other = createSecretbox({ secret: () => "another-secret-entirely-0123456789abcdef", salt: "library-room-links" });
      await db().update(invitees).set({ tokenSealed: other.encryptSecret(again) }).where(eq(invitees.id, willem.id));
      expect(await copyLink(db(), w.owner, willem.id)).toMatchObject({ ok: false, why: "secret-changed" });
      await db().update(invitees).set({ tokenSealed: roomLinkBox.encryptSecret(again) }).where(eq(invitees.id, willem.id));
      // The join link too.
      await updateRoomSettings(db(), w.owner, roomId, settingsFor());
      const join = tokenOfLink(await makeJoinLink(db(), w.owner, roomId));
      expect(await roomLinkAgain(db(), w.owner, roomId)).toEqual(expect.stringContaining(`/r/${join}/`));
      // Switched off, the join link and its sealed copy are forgotten together.
      await updateRoomSettings(db(), w.owner, roomId, settingsFor({ selfInvite: false }));
      expect((await db().select({ h: rooms.joinTokenHash, s: rooms.joinTokenSealed }).from(rooms).where(eq(rooms.id, roomId)))[0]).toEqual({ h: null, s: null });
      await updateRoomSettings(db(), w.owner, roomId, settingsFor());
      const join2 = tokenOfLink(await makeJoinLink(db(), w.owner, roomId));

      const [row] = await db().select().from(invitees).where(eq(invitees.id, willem.id));
      const [room] = await db().select().from(rooms).where(eq(rooms.id, roomId));
      const secrets = [again, join2, row!.tokenSealed!, room!.joinTokenSealed!];
      const access = (await roomFor(db(), w.owner, roomId))!;
      const screens = JSON.stringify({
        invitees: await listInvitees(db(), w.owner, access.room),
        gate: await gateScreen(db(), w.owner, access.room, true),
        rooms: await listRooms(db(), w.owner),
        mcp: await roomActivityReport(db(), { ...w.owner, role: "member", kind: "person" }, { limit: 50, offset: 0 }),
      });
      expect(screens).toContain(willem.email);
      for (const secret of secrets) expect(screens).not.toContain(secret);
      expect((await listInvitees(db(), w.owner, access.room))[0]).toMatchObject({ copyable: true });
      for (const secret of secrets) expect(logged.join("\n")).not.toContain(secret);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});
