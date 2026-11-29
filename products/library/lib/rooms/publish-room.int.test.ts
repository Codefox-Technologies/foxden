/**
 * Publishing a room a person made, and who can open it (0090; the rooms usability pass), against the
 * database. The part that decides who gets in: an open link lets in anyone who says who they are and hands nobody
 * another person's link; a blocked domain, a revoked address, a room an agent holds, a deleted room and an
 * unpublished one all stay shut; and nothing is mailed to an address nobody checked.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import postgres from "postgres";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, invitees, jobOutbox, rooms } from "@/lib/db/schema";
import { seedPerson } from "@/lib/test/shell-factories";
import { seedRoomWorld, type RoomWorld } from "@/lib/test/rooms";
import { roomFacts, roomReadiness } from "./builder";
import { invite, joinRoom, OPEN_JOIN_REFUSED, OPEN_LINK_PEOPLE, revokeInvitee } from "./invitees";
import { addItem } from "./items";
import { accessOf, CLOSED_STAYS_CLOSED, createRoom, makeJoinLink, OPEN_AND_CHECKED, deleteRoom, publishRoom, roomById, PUBLISH_FIRST, roomLinkAgain, setRoomAccess, unpublishRoom, updateRoomSettings, type RoomSettingsInput } from "./rooms";
import { changedSettings } from "./settings-form";
import { publishPreparedRoom } from "./publish-prepared";
import { visitRoom } from "./visitor";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

const db = () => getDb();
const tokenOf = (link: string) => link.split("/").filter(Boolean).pop()!;
const settings = (over: Partial<RoomSettingsInput> = {}): RoomSettingsInput => ({ name: "Apex: the proposal", preparedFor: "Apex Rigging", contactEmail: "", expiresOn: "", verifyEveryVisit: false, allowedDomains: "", blockedDomains: "", selfInvite: false, retentionDays: "", ...over });

let w: RoomWorld;
let roomId: string;
const room = async () => (await roomById(db(), roomId))!;
const facts = async () => roomFacts(db(), await room());
const publish = async (access: "named" | "domain" | "open") => publishRoom(db(), w.owner, roomId, access, await facts());
const join = async (address: string, name = "Someone") => db().transaction(async (tx) => joinRoom(tx, await room(), address, name, new Date(), "open"));

beforeEach(async () => {
  w = await seedRoomWorld();
  roomId = await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Apex: the proposal", preparedFor: null });
});

describe("publishing a room", () => {
  it("refuses an empty room, then publishes once: who and when are kept, and the room reads as published", async () => {
    await expect(publish("named")).rejects.toThrow("Add what the room shows");
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    expect((await roomReadiness(db(), await room())).state).toBe("ready");
    expect(await publish("named")).toBeNull();
    const first = await room();
    expect(first).toMatchObject({ publishedBy: w.owner.id, openLink: null, selfInvite: false, joinTokenHash: null });
    expect((await roomReadiness(db(), first)).state).toBe("shared");
    await publish("named");
    expect((await room()).publishedAt).toEqual(first.publishedAt);
    expect((await db().select({ action: audit.action }).from(audit).where(and(eq(audit.organisationId, w.org.id), eq(audit.subjectId, roomId)))).map((a) => a.action)).toContain("room.published");
  });

  it("is its managers' alone", async () => {
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    const other = await seedPerson(w.org);
    await expect(publishRoom(db(), other, roomId, "open", await facts())).rejects.toThrow();
    await expect(setRoomAccess(db(), other, roomId, "open")).rejects.toThrow();
    await expect(unpublishRoom(db(), other, roomId)).rejects.toThrow();
    expect(await room()).toMatchObject({ publishedAt: null, openLink: null });
  });

  it("the domain's way in still needs a domain named", async () => {
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    await expect(publish("domain")).rejects.toThrow("email domain");
    expect((await room()).publishedAt).toBeNull();
    await updateRoomSettings(db(), w.owner, roomId, settings({ allowedDomains: "apex.test" }));
    const link = await publish("domain");
    expect(accessOf(await room())).toBe("domain");
    expect(await visitRoom(db(), tokenOf(link!), undefined)).toMatchObject({ step: "join", open: false });
  });

  it("saving its settings does not open an unpublished room again until midnight", async () => {
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    await publish("named");
    const then = new Date("2026-11-16T09:00:00.000Z");
    await unpublishRoom(db(), w.owner, roomId, then);
    // The settings form shows when it closes as a day, and posts that day back with whatever else was changed.
    await updateRoomSettings(db(), w.owner, roomId, settings({ expiresOn: "2026-11-16", preparedFor: "Apex Rigging Ltd" }));
    expect(await room()).toMatchObject({ expiresAt: then, preparedFor: "Apex Rigging Ltd" });
    // Another day, or none, would open it again: that is publishing's alone (the rooms security review, finding 6),
    // and a refusal saves nothing else that was sent with it.
    await expect(updateRoomSettings(db(), w.owner, roomId, { expiresOn: "2026-12-01", preparedFor: "Someone else" })).rejects.toThrow(CLOSED_STAYS_CLOSED);
    await expect(updateRoomSettings(db(), w.owner, roomId, { expiresOn: "" })).rejects.toThrow(CLOSED_STAYS_CLOSED);
    expect(await room()).toMatchObject({ expiresAt: then, preparedFor: "Apex Rigging Ltd" });
    expect((await visitRoom(db(), tokenOf((await invite(db(), w.owner, roomId, { name: "Willem", email: "willem@apex.test", send: false })).link), undefined)).step).toBe("closed");
    // Published again it is open, and then its closing day is a setting like any other: that day's end.
    await publish("named");
    await updateRoomSettings(db(), w.owner, roomId, { expiresOn: "2026-12-01" });
    expect((await room()).expiresAt?.toISOString()).toBe("2026-12-01T23:59:59.999Z");
  });

  it("saves only what is sent: a form opened before someone else's change writes none of it back", async () => {
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    await publish("named");
    // What a settings form showed when it was opened, in the fields it posts.
    const shown = new FormData();
    for (const [k, v] of Object.entries({ was_preparedFor: "", was_contactEmail: "", was_expiresOn: "", was_allowedDomains: "", was_blockedDomains: "", was_retentionDays: "", was_verifyEveryVisit: "" })) shown.set(k, v);
    // Since then a colleague blocked a domain, named an allowed one, switched the address check on and unpublished the room.
    await updateRoomSettings(db(), w.owner, roomId, { blockedDomains: "rival.test", allowedDomains: "apex.test", verifyEveryVisit: true });
    const then = new Date("2026-11-16T09:00:00.000Z");
    await unpublishRoom(db(), w.owner, roomId, then);
    // The stale form is saved with one field changed: only that field is sent on, and only it is written.
    for (const [k, v] of Object.entries({ preparedFor: "Apex Rigging Ltd", contactEmail: "", expiresOn: "", allowedDomains: "", blockedDomains: "", retentionDays: "" })) shown.set(k, v);
    const patch = changedSettings(shown);
    expect(patch).toEqual({ preparedFor: "Apex Rigging Ltd" });
    await updateRoomSettings(db(), w.owner, roomId, patch);
    expect(await room()).toMatchObject({ preparedFor: "Apex Rigging Ltd", blockedDomains: ["rival.test"], allowedDomains: ["apex.test"], verifyEveryVisit: true, expiresAt: then });
    // A form that changed nothing sends nothing, and nothing is written or recorded.
    shown.set("preparedFor", "");
    expect(changedSettings(shown)).toEqual({});
    const rows = (await db().select({ id: audit.id }).from(audit).where(and(eq(audit.subjectId, roomId), eq(audit.action, "room.settings")))).length;
    await updateRoomSettings(db(), w.owner, roomId, {});
    await updateRoomSettings(db(), w.owner, roomId, { preparedFor: "Apex Rigging Ltd", blockedDomains: "rival.test" });
    expect((await db().select({ id: audit.id }).from(audit).where(and(eq(audit.subjectId, roomId), eq(audit.action, "room.settings")))).length).toBe(rows);
    // A form with no record of what it showed (an older page still open) is taken as changing every field it posts.
    const old = new FormData();
    old.set("preparedFor", "Apex");
    old.set("verifyEveryVisit", "on");
    expect(changedSettings(old)).toMatchObject({ preparedFor: "Apex", verifyEveryVisit: true });
  });

  it("the room's settings never leave a room people may join with no link to join by", async () => {
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    // A way in is for a room that is out: on a draft it is refused, and nothing of the save is kept.
    await expect(updateRoomSettings(db(), w.owner, roomId, settings({ allowedDomains: "apex.test", selfInvite: true }))).rejects.toThrow(PUBLISH_FIRST);
    expect(await room()).toMatchObject({ selfInvite: false, joinTokenHash: null, allowedDomains: [] });
    await publish("named");
    const { selfInvite: _, ...asTheScreenSends } = settings({ allowedDomains: "apex.test" });
    // The settings screen says nothing of who can open the room: saved on a room for named people, it stays one.
    await updateRoomSettings(db(), w.owner, roomId, asTheScreenSends);
    expect(await room()).toMatchObject({ selfInvite: false, joinTokenHash: null });
    // Switched on through the settings (the older way in to this choice), the room is given its link in the same step.
    await updateRoomSettings(db(), w.owner, roomId, settings({ allowedDomains: "apex.test", selfInvite: true }));
    const on = await room();
    expect(on.selfInvite).toBe(true);
    expect(on.joinTokenHash).toBeTruthy();
    expect(await roomLinkAgain(db(), w.owner, roomId)).toMatch(/\/r\/[A-Za-z0-9_-]{43}\/$/);
    // Saved again as the screen sends it, the way in and its link are as they were; with its last domain taken away it is refused.
    await updateRoomSettings(db(), w.owner, roomId, asTheScreenSends);
    expect(await room()).toMatchObject({ selfInvite: true, joinTokenHash: on.joinTokenHash });
    await expect(updateRoomSettings(db(), w.owner, roomId, { ...asTheScreenSends, allowedDomains: "" })).rejects.toThrow("needs at least one");
    expect(await room()).toMatchObject({ selfInvite: true, allowedDomains: ["apex.test"] });
  });
});

describe("a room open to anyone with its link", () => {
  let link: string;
  beforeEach(async () => {
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    link = (await publish("open"))!;
  });

  it("asks who they are, lets them in at a link of their own, and mails nothing to an address nobody checked", async () => {
    expect(await visitRoom(db(), tokenOf(link), undefined)).toMatchObject({ step: "join", open: true });
    const before = (await db().select({ id: jobOutbox.id }).from(jobOutbox)).length;
    const joined = await join("Dana@Globex.test", "Dana Whitfield");
    if (!joined.ok) throw new Error(joined.message);
    expect(joined.invitee).toMatchObject({ email: "dana@globex.test", name: "Dana Whitfield", selfInvited: true, unverified: true, sentAt: null, invitedBy: null });
    expect(joined.token).not.toBe(tokenOf(link));
    expect((await visitRoom(db(), joined.token, undefined)).step).toBe("open");
    expect((await db().select({ id: jobOutbox.id }).from(jobOutbox)).length).toBe(before);
  });

  it("keeps out a blocked domain and a revoked address, and stops at its ceiling", async () => {
    await updateRoomSettings(db(), w.owner, roomId, settings({ blockedDomains: "rival.test" }));
    // Saving the room's settings is not what ends an open link.
    expect(await room()).toMatchObject({ openLink: true });
    expect((await visitRoom(db(), tokenOf(link), undefined)).step).toBe("join");
    expect(await join("spy@rival.test")).toMatchObject({ ok: false });
    const dana = await join("dana@globex.test");
    if (!dana.ok) throw new Error(dana.message);
    await revokeInvitee(db(), w.owner, dana.invitee.id);
    expect(await join("dana@globex.test")).toMatchObject({ ok: false });
    expect((await visitRoom(db(), dana.token, undefined)).step).toBe("gone");
    await db().insert(invitees).values(Array.from({ length: OPEN_LINK_PEOPLE }, (_, k) => ({ id: `inv_cap_${roomId.slice(-6)}_${k}`, organisationId: w.org.id, roomId, tokenHash: createHash("sha256").update(`cap-${roomId}-${k}`).digest("hex"), name: `Guest ${k}`, email: `guest${k}@many.test`, selfInvited: true, unverified: true })));
    expect(await join("one-more@globex.test")).toEqual({ ok: false, message: OPEN_JOIN_REFUSED });
  });

  it("is not open by the checked way in, nor to a caller who says an address was checked when the room asks for none", async () => {
    expect(await db().transaction(async (tx) => joinRoom(tx, await room(), "dana@globex.test", "Dana"))).toMatchObject({ ok: false });
  });

  it("the link is its managers' to read again, stays the same link across a change of rule, and stops with named people only", async () => {
    expect(await roomLinkAgain(db(), w.owner, roomId)).toBe(link);
    await expect(roomLinkAgain(db(), await seedPerson(w.org), roomId)).rejects.toThrow();
    await updateRoomSettings(db(), w.owner, roomId, settings({ allowedDomains: "apex.test" }));
    expect(await setRoomAccess(db(), w.owner, roomId, "domain")).toBe(link);
    expect(await visitRoom(db(), tokenOf(link), undefined)).toMatchObject({ step: "join", open: false });
    // Under the domain's rule the open way in is shut, whatever the caller claims.
    expect(await join("dana@globex.test")).toMatchObject({ ok: false });
    expect(await setRoomAccess(db(), w.owner, roomId, "named")).toBeNull();
    expect((await visitRoom(db(), tokenOf(link), undefined)).step).toBe("gone");
    expect(await roomLinkAgain(db(), w.owner, roomId)).toBeNull();
  });

  it("unpublished, every link says the room has closed and nobody new gets in; published again, each opens as it was", async () => {
    const dana = await join("dana@globex.test");
    if (!dana.ok) throw new Error(dana.message);
    await unpublishRoom(db(), w.owner, roomId);
    expect((await visitRoom(db(), dana.token, undefined)).step).toBe("closed");
    expect((await visitRoom(db(), tokenOf(link), undefined)).step).toBe("closed");
    expect((await roomReadiness(db(), await room())).state).toBe("closed");
    expect(await publish("open")).toBe(link);
    expect((await visitRoom(db(), dana.token, undefined)).step).toBe("open");
    expect((await visitRoom(db(), tokenOf(link), undefined)).step).toBe("join");
  });

  it("a deleted room's link is an unknown one, and a room an agent holds takes nobody in whatever its row says", async () => {
    // A held room cannot be a published one (the database's own rule), so this is one never published, its row forced open.
    const heldId = await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Held", preparedFor: null });
    const forced = randomBytes(32).toString("base64url");
    await db().update(rooms).set({ held: true, preparedBy: w.owner.id, preparedAs: "draft", openLink: true, joinTokenHash: createHash("sha256").update(forced).digest("hex") }).where(eq(rooms.id, heldId));
    expect((await visitRoom(db(), forced, undefined)).step).toBe("gone");
    expect(await db().transaction(async (tx) => joinRoom(tx, (await roomById(db(), heldId))!, "dana@globex.test", "Dana", new Date(), "open"))).toMatchObject({ ok: false });
    await expect(setRoomAccess(db(), w.owner, heldId, "open")).rejects.toThrow("publish");
    await deleteRoom(db(), w.owner, roomId);
    expect((await visitRoom(db(), tokenOf(link), undefined)).step).toBe("gone");
  });
});

describe("the room's link and its domains, second round of the rooms security review", () => {
  const tokenHashOf = (token: string) => createHash("sha256").update(token).digest("hex");

  it("a link that cannot be shown again is kept, not replaced, when the room is published again or its way in changes; a new one is made only on purpose", async () => {
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    const link = (await publish("open"))!;
    const token = tokenOf(link);
    // Its sealed copy is lost (sealed under a secret since changed, or made before links were kept): people still hold the link.
    await db().update(rooms).set({ joinTokenSealed: null }).where(eq(rooms.id, roomId));
    expect(await roomLinkAgain(db(), w.owner, roomId)).toBeNull();
    await unpublishRoom(db(), w.owner, roomId);
    // Published again: no link can be handed back, and the one people hold is untouched and opens.
    expect(await publish("open")).toBeNull();
    expect(await room()).toMatchObject({ joinTokenHash: tokenHashOf(token), joinTokenSealed: null, openLink: true });
    expect((await visitRoom(db(), token, undefined)).step).toBe("join");
    // The way in changed to another that goes by the link: kept too.
    await updateRoomSettings(db(), w.owner, roomId, { allowedDomains: "apex.test" });
    expect(await setRoomAccess(db(), w.owner, roomId, "domain")).toBeNull();
    expect((await room()).joinTokenHash).toBe(tokenHashOf(token));
    expect(await visitRoom(db(), token, undefined)).toMatchObject({ step: "join", open: false });
    // A new link is the explicit step, its managers' alone: then the old one stops.
    await expect(makeJoinLink(db(), await seedPerson(w.org), roomId)).rejects.toThrow();
    const fresh = tokenOf(await makeJoinLink(db(), w.owner, roomId));
    expect(fresh).not.toBe(token);
    expect((await visitRoom(db(), token, undefined)).step).toBe("gone");
    expect((await visitRoom(db(), fresh, undefined)).step).toBe("join");
    expect(tokenOf((await roomLinkAgain(db(), w.owner, roomId))!)).toBe(fresh);
    // Named people only: there is no link to make.
    await setRoomAccess(db(), w.owner, roomId, "named");
    await expect(makeJoinLink(db(), w.owner, roomId)).rejects.toThrow("no link");
  });

  it("the domain named with a publish or a change of who can open it is saved with it or not at all", async () => {
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    // What the Publish dialog sends: the way in and the domain typed there. A domain that is no domain refuses all of it.
    await expect(publishRoom(db(), w.owner, roomId, "domain", await facts(), new Date(), "not a domain")).rejects.toThrow();
    expect(await room()).toMatchObject({ publishedAt: null, allowedDomains: [], selfInvite: false });
    const link = await publishRoom(db(), w.owner, roomId, "domain", await facts(), new Date(), "apex.test");
    expect(await room()).toMatchObject({ allowedDomains: ["apex.test"], selfInvite: true });
    expect(link).toMatch(/\/r\//);
    // A change of who can open it that is refused keeps the domains as they were.
    await setRoomAccess(db(), w.owner, roomId, "named");
    await updateRoomSettings(db(), w.owner, roomId, { verifyEveryVisit: true });
    await expect(setRoomAccess(db(), w.owner, roomId, "open", new Date(), "other.test")).rejects.toThrow(OPEN_AND_CHECKED);
    expect(await room()).toMatchObject({ allowedDomains: ["apex.test"], openLink: null });
  });

  it("a prepared room is published as it stands when its row is held, not as it was read a moment before", async () => {
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    await db().update(rooms).set({ held: true, preparedBy: w.owner.id, preparedAs: "draft", preparedAccess: "open" }).where(eq(rooms.id, roomId));
    const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    const watch = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const hasRow = new Promise<void>((r) => (locked = r));
      // Someone switches the address check on while the publish is on its way to the room's row.
      const switching = other.begin(async (tx) => {
        await tx`SELECT 1 FROM rooms WHERE id = ${roomId} FOR UPDATE`;
        locked();
        await held;
        await tx`UPDATE rooms SET verify_every_visit = true WHERE id = ${roomId}`;
      });
      await hasRow;
      const publishing = publishPreparedRoom(db(), w.owner, roomId, { send: false }).then(
        () => "published",
        (e: Error) => e.message,
      );
      for (let k = 0; k < 200; k++) {
        const [r] = await watch`SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE NOT l.granted AND a.datname = current_database()`;
        if ((r!.n as number) > 0) break;
        await new Promise((done) => setTimeout(done, 25));
      }
      release();
      await switching;
      // An open link and a check of every address do not go together: read under the lock, the publish is refused.
      expect(await publishing).toBe(OPEN_AND_CHECKED);
    } finally {
      await other.end();
      await watch.end();
    }
    expect(await room()).toMatchObject({ held: true, publishedAt: null, openLink: null, verifyEveryVisit: true });
  });
});
