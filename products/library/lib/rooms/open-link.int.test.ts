/**
 * A room open to anyone with its link, after the rooms security review, against the database:
 *
 * - **an address is never a way back in** (finding 1): typing one that already has a row in the room opens nothing,
 *   whoever's row it is, and a returning browser is led to its own link only by the reference it holds;
 * - **an open link and a check of every visitor's address do not go together** (finding 2), in either order, no code
 *   is mailed to an address nobody checked, and one invitee's codes are counted on their own, not against the room;
 * - **the link is throttled and tells nobody who is in the room** (finding 3): one sentence for every refusal, joins
 *   counted per hour, the ceiling counted with the room's row held, the owner told once when it is reached and
 *   nothing before, and what a passed-around link left behind cleared in one step.
 */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { shareSettings } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { audit, invitees, jobOutbox, notifications, roomEvents, roomItems, shareCodes, shareSessions } from "@/lib/db/schema";
import { readVisitIn } from "@/lib/outsiders/session";
import { requestCodeIn } from "@/lib/outsiders/verify";
import { seedPerson } from "@/lib/test/shell-factories";
import { seedRoomWorld, type RoomWorld } from "@/lib/test/rooms";
import { deliver, post, stand } from "@/lib/test/visits";
import { roomFacts } from "./builder";
import { provedAddress } from "./gate/visit";
import { invite, joinRoom, listInvitees, markArrived, newInviteeLink, OPEN_JOIN_REFUSED, OPEN_LINK_PEOPLE, removeUnopenedJoiners, revokeInvitee } from "./invitees";
import { addItem } from "./items";
import { rememberJoiner, RETURN_COOKIE, returningLink } from "./returning";
import { OPEN_JOINS_DEFAULT, OPEN_JOINS_MAX, OPEN_JOINS_WORDS } from "./open-link-limit";
import { createRoom, OPEN_AND_CHECKED, publishRoom, roomById, setOpenJoinsHourly, setRoomAccess, updateRoomSettings } from "./rooms";
import { NOT_OPEN_TO, requestJoinCode, requestVisitCode, UNCHECKED_ADDRESS, visitRoom } from "./visitor";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

const db = () => getDb();
const tokenOf = (link: string) => link.split("/").filter(Boolean).pop()!;

let w: RoomWorld;
let roomId: string;
let link: string;
const room = async (id = roomId) => (await roomById(db(), id))!;
const join = async (address: string, name = "Someone", now = new Date(), id = roomId) => db().transaction(async (tx) => joinRoom(tx, await room(id), address, name, now, "open"));
const people = (id = roomId) => db().select().from(invitees).where(eq(invitees.roomId, id));
const told = () => db().select().from(notifications).where(eq(notifications.organisationId, w.org.id));

/** A room with one page, published as `access`. */
async function published(access: "named" | "open", name = "Apex: the proposal"): Promise<{ id: string; link: string | null }> {
  const id = await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name, preparedFor: null });
  await addItem(db(), w.owner, id, { pageId: w.doc, version: "latest" });
  return { id, link: await publishRoom(db(), w.owner, id, access, await roomFacts(db(), await room(id))) };
}

beforeEach(async () => {
  w = await seedRoomWorld();
  const made = await published("open");
  roomId = made.id;
  link = made.link!;
});

describe("an address is never a way back in (finding 1)", () => {
  it("typing an address that is already in the room opens nothing, whoever's row it is, and every refusal is the one sentence", async () => {
    const dana = await join("dana@globex.test", "Dana Whitfield");
    if (!dana.ok) throw new Error(dana.message);
    // The same address again, typed by anyone holding the room's link: not Dana's link, not her row, nothing new.
    const again = await join("Dana@Globex.test", "Not Dana");
    expect(again).toEqual({ ok: false, message: OPEN_JOIN_REFUSED });
    expect(JSON.stringify(again)).not.toContain(dana.token);
    // Someone a person invited by name, and someone whose link was revoked.
    const willem = await invite(db(), w.owner, roomId, { name: "Willem", email: "willem@apex.test", send: false });
    expect(await join("willem@apex.test", "Not Willem")).toEqual({ ok: false, message: OPEN_JOIN_REFUSED });
    const gone = await join("zia@apex.test");
    if (!gone.ok) throw new Error(gone.message);
    await revokeInvitee(db(), w.owner, gone.invitee.id);
    expect(await join("zia@apex.test")).toEqual({ ok: false, message: OPEN_JOIN_REFUSED });
    // A blocked domain is told nothing else either.
    await updateRoomSettings(db(), w.owner, roomId, { blockedDomains: "rival.test" });
    expect(await join("spy@rival.test")).toEqual({ ok: false, message: OPEN_JOIN_REFUSED });
    expect((await people()).map((p) => p.email).sort()).toEqual(["dana@globex.test", "willem@apex.test", "zia@apex.test"]);
    // Dana's own link and Willem's still open, each as themselves.
    expect(await visitRoom(db(), dana.token, undefined)).toMatchObject({ step: "open", invitee: { id: dana.invitee.id } });
    expect(await visitRoom(db(), tokenOf(willem.link), undefined)).toMatchObject({ step: "open", invitee: { id: willem.inviteeId } });
  });

  it("a returning browser is led to its own link by the reference it holds, which says nothing and opens no visit", async () => {
    const now = new Date();
    const joined = await db().transaction(async (tx) => {
      const j = await joinRoom(tx, await room(), "dana@globex.test", "Dana", now, "open");
      if (!j.ok) throw new Error(j.message);
      return { ...j, cookie: await rememberJoiner(tx, await room(), j.invitee, tokenOf(link), now) };
    });
    const { cookie } = joined;
    expect(cookie).toMatchObject({ name: RETURN_COOKIE, options: { httpOnly: true, sameSite: "lax", path: `/r/${tokenOf(link)}` } });
    // Nothing but an unguessable reference: no link, no id, no address.
    expect(cookie.value).toMatch(/^lrt_[A-Za-z0-9_-]{20,}$/);
    for (const secret of [joined.token, joined.invitee.id, "dana", roomId]) expect(cookie.value).not.toContain(secret);
    expect(await db().select().from(shareSessions).where(eq(shareSessions.id, cookie.value))).toHaveLength(0);
    expect(await returningLink(db(), await room(), cookie.value, now)).toBe(joined.token);
    // The reference is no visit: handed in as a visit's cookie on their own link, it is nobody's visit.
    expect(await readVisitIn(db(), { kind: "room", roomId, inviteeId: joined.invitee.id, organisationId: w.org.id }, cookie.value, now)).toBeNull();
    // Without it, with one made up, or with another room's, a browser is a newcomer.
    expect(await returningLink(db(), await room(), undefined, now)).toBeNull();
    expect(await returningLink(db(), await room(), "lrt_made-up-reference-of-about-the-right-length", now)).toBeNull();
    const other = await published("open", "Another room");
    expect(await returningLink(db(), await room(other.id), cookie.value, now)).toBeNull();
    // Past its end.
    expect(await returningLink(db(), await room(), cookie.value, new Date(now.getTime() + 181 * 86_400_000))).toBeNull();
    // A domain since blocked, a room that no longer takes an open link, and a revoked invitation are not led to.
    await updateRoomSettings(db(), w.owner, roomId, { blockedDomains: "globex.test" });
    expect(await returningLink(db(), await room(), cookie.value, now)).toBeNull();
    await updateRoomSettings(db(), w.owner, roomId, { blockedDomains: "" });
    expect(await returningLink(db(), await room(), cookie.value, now)).toBe(joined.token);
    await setRoomAccess(db(), w.owner, roomId, "named");
    expect(await returningLink(db(), await room(), cookie.value, now)).toBeNull();
    await setRoomAccess(db(), w.owner, roomId, "open");
    await revokeInvitee(db(), w.owner, joined.invitee.id);
    expect(await returningLink(db(), await room(), cookie.value, now)).toBeNull();
  });

  it("a person's link made again cuts off the browser that held the old one", async () => {
    const now = new Date();
    const joined = await db().transaction(async (tx) => {
      const j = await joinRoom(tx, await room(), "dana@globex.test", "Dana", now, "open");
      if (!j.ok) throw new Error(j.message);
      return { ...j, cookie: await rememberJoiner(tx, await room(), j.invitee, tokenOf(link), now) };
    });
    expect(await returningLink(db(), await room(), joined.cookie.value, now)).toBe(joined.token);
    // The owner makes Dana a new link (the old one was passed on, say): the old browser is led nowhere, least of all to the new link.
    const again = await newInviteeLink(db(), w.owner, joined.invitee.id, { send: false });
    expect(tokenOf(again.link)).not.toBe(joined.token);
    expect(await returningLink(db(), await room(), joined.cookie.value, now)).toBeNull();
    expect((await visitRoom(db(), joined.token, undefined)).step).toBe("gone");
    expect((await visitRoom(db(), tokenOf(again.link), undefined)).step).toBe("open");
  });

  it("a reference never leads to an invitation a person made, even one it was pointed at", async () => {
    const willem = await invite(db(), w.owner, roomId, { name: "Willem", email: "willem@apex.test", send: false });
    const cookie = await rememberJoiner(db(), await room(), { id: willem.inviteeId }, tokenOf(link));
    expect(await returningLink(db(), await room(), cookie.value)).toBeNull();
  });

  it("an address given at an open link proves nothing about who they are", async () => {
    const dana = await join("dana@globex.test");
    if (!dana.ok) throw new Error(dana.message);
    expect(await provedAddress(db(), { room: await room(), invitee: dana.invitee, visit: null } as never)).toBeNull();
  });
});

describe("an open link and a check of every visitor's address (finding 2)", () => {
  it("are refused together, in either order, with the room left as it was", async () => {
    await expect(updateRoomSettings(db(), w.owner, roomId, { verifyEveryVisit: true })).rejects.toThrow(OPEN_AND_CHECKED);
    expect(await room()).toMatchObject({ openLink: true, verifyEveryVisit: false });
    // The other order: the check first, then the open link, at publishing and afterwards.
    const id = await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Checked", preparedFor: null });
    await addItem(db(), w.owner, id, { pageId: w.doc, version: "latest" });
    await updateRoomSettings(db(), w.owner, id, { verifyEveryVisit: true });
    await expect(publishRoom(db(), w.owner, id, "open", await roomFacts(db(), await room(id)))).rejects.toThrow(OPEN_AND_CHECKED);
    expect(await room(id)).toMatchObject({ publishedAt: null, openLink: null, joinTokenHash: null, verifyEveryVisit: true });
    await publishRoom(db(), w.owner, id, "named", await roomFacts(db(), await room(id)));
    await expect(setRoomAccess(db(), w.owner, id, "open")).rejects.toThrow(OPEN_AND_CHECKED);
    expect(await room(id)).toMatchObject({ openLink: null, joinTokenHash: null, verifyEveryVisit: true });
  });

  it("no code is mailed to an address given at an open link, when the room later checks addresses", async () => {
    const dana = await join("victim@elsewhere.test", "Anyone");
    if (!dana.ok) throw new Error(dana.message);
    await setRoomAccess(db(), w.owner, roomId, "named");
    await updateRoomSettings(db(), w.owner, roomId, { verifyEveryVisit: true });
    const v = await visitRoom(db(), dana.token, undefined);
    if (v.step !== "verify") throw new Error(`expected the verify step, got ${v.step}`);
    const jobs = (await db().select({ id: jobOutbox.id }).from(jobOutbox)).length;
    expect(await requestVisitCode(db(), v)).toMatchObject({ ok: false, message: UNCHECKED_ADDRESS });
    expect(await db().select().from(shareCodes).where(eq(shareCodes.roomId, roomId))).toHaveLength(0);
    expect((await db().select({ id: jobOutbox.id }).from(jobOutbox)).length).toBe(jobs);
    // Someone a person invited by name is mailed theirs.
    const willem = await invite(db(), w.owner, roomId, { name: "Willem", email: "willem@apex.test", send: false });
    const named = await visitRoom(db(), tokenOf(willem.link), undefined);
    if (named.step !== "verify") throw new Error(`expected the verify step, got ${named.step}`);
    expect(await requestVisitCode(db(), named)).toMatchObject({ ok: true });
  });

  it("one invitee's codes are counted on their own: asking again and again spends nothing of anyone else's, nor of the room's link", async () => {
    const limits = shareSettings();
    const now = new Date();
    const scope = (inviteeId: string | null) => ({ kind: "room" as const, roomId, inviteeId, organisationId: w.org.id });
    const ask = (inviteeId: string | null, address: string) => db().transaction((tx) => requestCodeIn(tx, scope(inviteeId), address, now));
    await setRoomAccess(db(), w.owner, roomId, "named");
    const [one, two, three] = await Promise.all(["one", "two", "three"].map(async (n) => (await invite(db(), w.owner, roomId, { name: n, email: `${n}@apex.test`, send: false })).inviteeId));
    // One invitee asks for as many codes as a whole link takes in an hour, to a fresh address each time (the
    // per-address count is another limit, and not what is asked about here).
    for (let k = 0; k < limits.codesPerLinkHourly; k++) expect((await ask(one!, `one-${k}@apex.test`)).ok, `code ${k}`).toBe(true);
    expect(await ask(one!, "one-more@apex.test")).toMatchObject({ ok: false, reason: "rate-limited" });
    // Before the fix that was the room's whole count, and everyone else was locked out for the hour.
    expect(await ask(two!, "two@apex.test")).toMatchObject({ ok: true });
    expect(await ask(null, "joiner@apex.test")).toMatchObject({ ok: true });
    // People inviting themselves share one count of their own, with its own ceiling.
    for (let k = 1; k < limits.joinCodesPerLinkHourly; k++) expect((await ask(null, `joiner-${k}@apex.test`)).ok, `join code ${k}`).toBe(true);
    expect(await ask(null, "joiner-last@apex.test")).toMatchObject({ ok: false, reason: "rate-limited" });
    expect(await ask(three!, "three@apex.test")).toMatchObject({ ok: true });
  });
});

describe("the link is throttled, counted honestly and easy to clean up (finding 3)", () => {
  it("lets in so many newcomers an hour by one link, tells the owner once when it turns people away, and a try that is refused spends nothing", async () => {
    // A room with no number of its own: the default (0099), no longer three times a link's codes.
    const limit = OPEN_JOINS_DEFAULT;
    expect([limit, (await room()).openJoinsHourly]).toEqual([100, null]);
    const now = new Date();
    const first = await join("first@many.test", "First", now);
    expect(first.ok).toBe(true);
    // Someone hammering the link with an address already in the room, and one at a blocked domain: each is refused,
    // and none of it is counted against the people still to come (before the fix each such try spent a place, so
    // sixty of them shut every newcomer out for the hour).
    await updateRoomSettings(db(), w.owner, roomId, { blockedDomains: "rival.test" });
    for (let k = 0; k < limit + 5; k++) expect(await join(k % 2 ? "first@many.test" : `spy${k}@rival.test`, "Again", now)).toEqual({ ok: false, message: OPEN_JOIN_REFUSED });
    for (let k = 1; k < limit; k++) expect((await join(`guest${k}@many.test`, "Guest", now)).ok, `newcomer ${k}`).toBe(true);
    expect(await told()).toHaveLength(0);
    // The hour's places are taken: the next newcomers are turned away in the same sentence, and the owner is told, once.
    expect(await join("late@many.test", "Late", now)).toEqual({ ok: false, message: OPEN_JOIN_REFUSED });
    expect(await join("later@many.test", "Later", now)).toEqual({ ok: false, message: OPEN_JOIN_REFUSED });
    expect((await people()).some((p) => p.email === "late@many.test")).toBe(false);
    expect((await told()).map((n) => [n.userId, n.kind])).toEqual([[w.owner.id, "room.link-busy"]]);
    // Another room's link has its own count, and an hour later this one lets people in again.
    const other = await published("open", "Another room");
    expect(await join("late@many.test", "Late", now, other.id)).toMatchObject({ ok: true });
    expect(await join("late@many.test", "Late", new Date(now.getTime() + 61 * 60_000))).toMatchObject({ ok: true });
  });

  it("honours the room's own number: a room set to 2 refuses the third newcomer within the hour, says the number to its owner, and lets them in the next hour", async () => {
    expect(await setOpenJoinsHourly(db(), w.owner, roomId, 2)).toBe(2);
    expect((await room()).openJoinsHourly).toBe(2);
    expect((await db().select().from(audit).where(and(eq(audit.subjectId, roomId), eq(audit.action, "room.open-joins")))).map((a) => a.detail)).toEqual([{ hourly: 2, was: 100 }]);
    const now = new Date();
    expect((await join("one@few.test", "One", now)).ok).toBe(true);
    // A refused try (the address is already in) still spends nothing.
    for (let k = 0; k < 5; k++) expect(await join("one@few.test", "One again", now)).toEqual({ ok: false, message: OPEN_JOIN_REFUSED });
    expect((await join("two@few.test", "Two", now)).ok).toBe(true);
    expect(await join("three@few.test", "Three", now)).toEqual({ ok: false, message: OPEN_JOIN_REFUSED });
    const [note] = await told();
    expect(note).toMatchObject({ userId: w.owner.id, kind: "room.link-busy", href: `/rooms/${roomId}?panel=share` });
    expect(note!.body).toContain("2 people came in by the room's link within an hour");
    expect(note!.body).toContain('change "New people an hour" under Who can open it, in the room\'s Share panel');
    // Another room keeps the default, and an hour later this one lets the third in.
    const other = await published("open", "A roomier room");
    expect((await room(other.id)).openJoinsHourly).toBeNull();
    for (const who of ["a", "b", "c"]) expect((await join(`${who}@few.test`, who, now, other.id)).ok).toBe(true);
    expect(await join("three@few.test", "Three", new Date(now.getTime() + 61 * 60_000))).toMatchObject({ ok: true });
    // Raised, the same hour has places again.
    await setOpenJoinsHourly(db(), w.owner, roomId, "25");
    expect((await join("four@few.test", "Four", now)).ok).toBe(true);
  });

  it("takes a whole number from 1 to what a link holds in all, from the room's managers, on a room anyone with the link can open", async () => {
    expect(OPEN_JOINS_MAX).toBe(OPEN_LINK_PEOPLE);
    for (const bad of [0, 501, 2.5, "ten", "", null, undefined]) await expect(setOpenJoinsHourly(db(), w.owner, roomId, bad), String(bad)).rejects.toThrow(OPEN_JOINS_WORDS.bounds);
    expect((await room()).openJoinsHourly).toBeNull();
    for (const ok of [1, 500]) expect(await setOpenJoinsHourly(db(), w.owner, roomId, ok)).toBe(ok);
    // Someone who does not manage the room is refused, and it stays as it was.
    const other = await seedPerson(w.org);
    await expect(setOpenJoinsHourly(db(), other, roomId, 25)).rejects.toThrow();
    expect((await room()).openJoinsHourly).toBe(500);
    // The number belongs to the open link: with another way in it is refused, and what was set is kept for when the link opens again.
    await setRoomAccess(db(), w.owner, roomId, "named");
    await expect(setOpenJoinsHourly(db(), w.owner, roomId, 25)).rejects.toThrow(OPEN_JOINS_WORDS.notOpen);
    expect((await room()).openJoinsHourly).toBe(500);
  });

  it("a burst of code requests at once is counted one by one: no more are mailed than the address takes in an hour", async () => {
    const limits = shareSettings();
    await setRoomAccess(db(), w.owner, roomId, "named");
    // An address no other test has asked a code for within the hour.
    const address = `burst-${roomId.slice(-8).toLowerCase()}@apex.test`;
    const { inviteeId } = await invite(db(), w.owner, roomId, { name: "Willem", email: address, send: false });
    const now = new Date();
    const scope = { kind: "room" as const, roomId, inviteeId, organisationId: w.org.id };
    const burst = await Promise.all(Array.from({ length: limits.codesPerAddressHourly + 4 }, () => db().transaction((tx) => requestCodeIn(tx, scope, address, now))));
    expect(burst.filter((r) => r.ok)).toHaveLength(limits.codesPerAddressHourly);
    expect(await db().select().from(shareCodes).where(eq(shareCodes.inviteeId, inviteeId))).toHaveLength(limits.codesPerAddressHourly);
  });

  it("an open room's link mails nobody a code, whatever domains the room still lists", async () => {
    await updateRoomSettings(db(), w.owner, roomId, { allowedDomains: "apex.test" });
    const v = await visitRoom(db(), tokenOf(link), undefined);
    if (v.step !== "join") throw new Error(`expected the join step, got ${v.step}`);
    const jobs = (await db().select({ id: jobOutbox.id }).from(jobOutbox)).length;
    expect(await requestJoinCode(db(), v, "victim@apex.test")).toEqual({ ok: false, reason: "invalid", message: NOT_OPEN_TO });
    expect(await db().select().from(shareCodes).where(eq(shareCodes.roomId, roomId))).toHaveLength(0);
    expect((await db().select({ id: jobOutbox.id }).from(jobOutbox)).length).toBe(jobs);
    // The same room opened to its domains instead does mail the code, to an address its domains cover and no other.
    await setRoomAccess(db(), w.owner, roomId, "domain");
    const domain = await visitRoom(db(), tokenOf(link), undefined);
    if (domain.step !== "join") throw new Error(`expected the join step, got ${domain.step}`);
    expect(await requestJoinCode(db(), domain, "someone@elsewhere.test")).toMatchObject({ ok: false, message: NOT_OPEN_TO });
    expect(await requestJoinCode(db(), domain, "zia@apex.test")).toMatchObject({ ok: true });
  });

  it("takes the last place once when two arrive together, refuses the next in the same sentence, and tells the owner once", async () => {
    await db().insert(invitees).values(Array.from({ length: OPEN_LINK_PEOPLE - 1 }, (_, k) => ({ id: `inv_cap_${roomId.slice(-6)}_${k}`, organisationId: w.org.id, roomId, tokenHash: createHash("sha256").update(`cap-${roomId}-${k}`).digest("hex"), name: `Guest ${k}`, email: `guest${k}@many.test`, selfInvited: true, unverified: true })));
    expect(await told()).toHaveLength(0);
    const both = await Promise.all([join("first@globex.test"), join("second@globex.test")]);
    expect(both.filter((j) => j.ok)).toHaveLength(1);
    expect(both.find((j) => !j.ok)).toEqual({ ok: false, message: OPEN_JOIN_REFUSED });
    expect((await people()).filter((p) => p.unverified)).toHaveLength(OPEN_LINK_PEOPLE);
    expect(await join("third@globex.test")).toEqual({ ok: false, message: OPEN_JOIN_REFUSED });
    const notes = await told();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ userId: w.owner.id, kind: "room.link-full" });
  });

  it("a first read by someone who came by the link tells the owner, as anyone's does", async () => {
    const mail = await stand("resend");
    const slack = await stand("slack");
    try {
      const dana = await join("dana@globex.test", "Dana Whitfield");
      if (!dana.ok) throw new Error(dana.message);
      // Joining told nobody anything.
      expect(await told()).toHaveLength(0);
      const [item] = await db().select({ id: roomItems.id }).from(roomItems).where(eq(roomItems.roomId, roomId));
      const clock = { t: Date.now() };
      const opened = await post(clock, dana.token, "open", { item: item!.id });
      for (let k = 0; k < 2; k++) {
        clock.t += 15_000;
        await post(clock, dana.token, "beat", { sid: opened.sid, item: item!.id, active: 15, sections: {}, depth: 1 });
      }
      await deliver(mail, slack);
      const notes = (await told()).filter((n) => n.roomId === roomId);
      expect(notes.map((n) => [n.userId, n.kind])).toEqual([[w.owner.id, "room.opened"]]);
      expect(notes[0]!.title).toContain("Dana Whitfield");
      expect((await people()).find((p) => p.id === dana.invitee.id)!.firstSeenAt).not.toBeNull();
    } finally {
      await mail.close();
      await slack.close();
    }
  });

  it("people who only gave a name at the link tell the owner nothing, and those who never came in are cleared in one step; someone served the room is not one", async () => {
    const jobs = (await db().select({ id: jobOutbox.id }).from(jobOutbox)).length;
    const junk = [await join("a@junk.test"), await join("b@junk.test"), await join("c@junk.test")];
    const reader = await join("dana@globex.test", "Dana");
    const acted = await join("eve@globex.test", "Eve");
    if (!reader.ok || !acted.ok || junk.some((j) => !j.ok)) throw new Error("a join was refused");
    // Joining alone is no alert, no notification and no mail to anyone.
    expect(await told()).toHaveLength(0);
    expect((await db().select({ id: jobOutbox.id }).from(jobOutbox)).length).toBe(jobs);
    // One of them read something, one took a step; someone invited by name has not opened theirs yet.
    await db().update(invitees).set({ firstSeenAt: new Date(), lastSeenAt: new Date() }).where(eq(invitees.id, reader.invitee.id));
    await db().insert(roomEvents).values({ id: `rev_test_${acted.invitee.id}`, organisationId: w.org.id, roomId, inviteeId: acted.invitee.id, kind: "gate.accepted", at: new Date() });
    const willem = await invite(db(), w.owner, roomId, { name: "Willem", email: "willem@apex.test", send: false });
    // Only the room's managers clear it.
    await expect(removeUnopenedJoiners(db(), await seedPerson(w.org), roomId)).rejects.toThrow();
    expect(await people()).toHaveLength(6);
    // And someone who was served the room's front page at their own link and touched nothing (the visit tracker
    // counts nothing until a real input): they have opened the room. They are not counted, and not removed.
    const looked = await join("fay@globex.test", "Fay");
    if (!looked.ok) throw new Error(looked.message);
    const before = await listInvitees(db(), w.owner, await room());
    expect(before.filter((p) => p.neverArrived).map((p) => p.email).sort()).toEqual(["a@junk.test", "b@junk.test", "c@junk.test", "fay@globex.test"]);
    await markArrived(db(), await room(), looked.invitee);
    await markArrived(db(), await room(), looked.invitee);
    expect(await db().select().from(roomEvents).where(and(eq(roomEvents.inviteeId, looked.invitee.id), eq(roomEvents.kind, "arrived")))).toHaveLength(1);
    // It is no visit and no open: the person's row is as it was.
    expect((await people()).find((p) => p.id === looked.invitee.id)).toMatchObject({ firstSeenAt: null, lastSeenAt: null });
    // Someone invited by name is never marked this way (their link is mailed, and a mail scanner loading it has opened nothing).
    await markArrived(db(), await room(), { id: willem.inviteeId, unverified: null });
    expect(await db().select().from(roomEvents).where(and(eq(roomEvents.inviteeId, willem.inviteeId), eq(roomEvents.kind, "arrived")))).toHaveLength(0);
    const listed = await listInvitees(db(), w.owner, await room());
    expect(listed.filter((p) => p.neverArrived).map((p) => p.email).sort()).toEqual(["a@junk.test", "b@junk.test", "c@junk.test"]);
    expect(await people()).toHaveLength(7);
    expect(await removeUnopenedJoiners(db(), w.owner, roomId)).toBe(3);
    expect((await people()).map((p) => p.email).sort()).toEqual(["dana@globex.test", "eve@globex.test", "fay@globex.test", "willem@apex.test"]);
    expect((await visitRoom(db(), looked.token, undefined)).step).toBe("open");
    expect((await visitRoom(db(), junk[0]!.ok ? junk[0]!.token : "", undefined)).step).toBe("gone");
    expect((await visitRoom(db(), reader.token, undefined)).step).toBe("open");
    expect((await visitRoom(db(), tokenOf(willem.link), undefined)).step).toBe("open");
    expect(await db().select().from(audit).where(and(eq(audit.subjectId, roomId), eq(audit.action, "room.unopened_removed")))).toMatchObject([{ actorId: w.owner.id, detail: { removed: 3 } }]);
    // Nothing left to clear: nothing is written.
    expect(await removeUnopenedJoiners(db(), w.owner, roomId)).toBe(0);
    expect(await db().select().from(audit).where(and(eq(audit.subjectId, roomId), eq(audit.action, "room.unopened_removed")))).toHaveLength(1);
  });
});
