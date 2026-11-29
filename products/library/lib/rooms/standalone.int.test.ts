/**
 * §18's "a room works with nothing else installed", against the database: no Foxden Admin, no Fennec, no
 * Corsac. A room with a doc, a PDF and an artifact; two invitees, each mailed a link of their own (to a
 * stand-in for Resend on a local port, never a real mail); revocation; allowed and blocked domains, and
 * someone inviting themselves; verification on every visit; and the controls, the watermark's address
 * read back out of the downloaded PDF.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { extractText, getDocumentProxy } from "unpdf";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { codefoxAuthConfig, corsac, corsacEvents, fennecPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { brands, invitees, jobOutbox, roomEvents, roomItems } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { volumeStore } from "@/lib/files/store";
import { roomHandlers } from "@/lib/outbox/handlers/rooms";
import { createDeliveryLane } from "@/lib/outbox/worker";
import { passStepIn, roomPath } from "@/lib/outsiders/session";
import { checkCodeIn, requestCodeIn } from "@/lib/outsiders/verify";
import { asBefore0096, seedRoomWorld, type RoomWorld } from "@/lib/test/rooms";
import { answerDownload, answerItemFile } from "./http";
import { invite, inviteMany, joinRoom, revokeInvitee, sendInvitations } from "./invitees";
import { addItem, updateItem, type ItemSettings } from "./items";
import { referenceSources } from "./references/add";
import { deriveAccent, lookOf } from "./look";
import { itemView, liveItems } from "./deliver";
import { createRoom, roomById, setRoomLook, updateRoomSettings, type RoomSettingsInput } from "./rooms";
import { visitRoom } from "./visitor";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
  for (const k of ["CODEFOX_APEX", "CODEFOX_AUTH_ISSUER", "FENNEC_ORIGIN", "LIBRARY_FENNEC_SECRET", "CORSAC_ORIGIN", "CORSAC_API_KEY", "CORSAC_WEBHOOK_SECRET", "LIBRARY_CORSAC_SECRET", "ADMIN_ORIGIN"]) delete process.env[k];
});

const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-rooms-standalone-"));
const store = volumeStore(root);
const mails: Array<{ to: string[]; subject: string; text: string }> = [];
let server: Server;
let apiUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      mails.push(JSON.parse(raw));
      res.writeHead(200, { "content-type": "application/json" }).end('{"id":"email_test"}');
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(root, { recursive: true, force: true });
});

/** The delivery lane's room mail, run once as the extractor would, to the stand-in. */
async function deliver(): Promise<void> {
  // One at a time, oldest first, so the newest mail to an address is the last to arrive (lib/test/gate.ts).
  const lane = createDeliveryLane(db(), { batch: 1, handlers: [roomHandlers({ apiUrl })] });
  for (let i = 0; i < 100 && (await lane.tick("rooms-standalone")) > 0; i++);
}
const mailTo = (to: string) => mails.filter((m) => m.to.includes(to)).at(-1);
const linkIn = (text: string) => /https?:\/\/\S+\/r\/([A-Za-z0-9_-]{43})\//.exec(text)?.[1];
const codeIn = (text: string) => /\b(\d{6})\b/.exec(text)?.[1];

let w: RoomWorld;
let roomId: string;
const settings = (over: Partial<RoomSettingsInput> = {}): RoomSettingsInput => ({ name: "Apex Rigging: the proposal", preparedFor: "Apex Rigging", contactEmail: "", expiresOn: "", verifyEveryVisit: false, allowedDomains: "", blockedDomains: "", selfInvite: false, retentionDays: "", ...over });
const itemSettings = (over: Partial<ItemSettings> & { title: string; slug: string }): ItemSettings => ({ summary: "", aliases: "", downloadAlias: "", downloadName: "", downloads: true, watermark: false, print: true, gated: false, isHome: false, ...over });

beforeEach(async () => {
  mails.length = 0;
  w = await seedRoomWorld({ store });
  roomId = await asBefore0096(await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Apex Rigging: the proposal", preparedFor: null }));
});

describe("a room with nothing else installed", () => {
  it("runs with no Admin, Fennec or Corsac set: the predicates are off and nothing is asked of them", () => {
    expect(codefoxAuthConfig()).toBeNull();
    expect(fennecPeer()).toBeNull();
    expect(corsac()).toBeNull();
    expect(corsacEvents()).toBeNull();
  });

  it("a reference to another product's document is the visitor's neutral line, and nobody is asked, while the room's own pages show as ever", async () => {
    expect((await referenceSources(db(), w.org.id)).map((s) => s.ready)).toEqual([false, false]);
    const deck = await addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest" });
    // A reference added while Corsac was paired (written here directly: nothing can add one now) stays in the room.
    const ref = newId("rit");
    await db().insert(roomItems).values({ id: ref, organisationId: w.org.id, roomId, position: 9, pageId: null, refApp: "corsac", refType: "signed-document", refId: "doc_Q2n8xK4pL7aB9cD1", refSha256: "a".repeat(64), refTitle: "Apex mutual NDA", title: "Apex mutual NDA", slug: "apex-mutual-nda", addedBy: w.owner.id });
    const token = (await invite(db(), w.owner, roomId, { name: "Willem", email: "willem@apex.test", send: false })).link.split("/").filter(Boolean).pop()!;
    const network = vi.fn(async () => Response.json({}));
    vi.stubGlobal("fetch", network);
    try {
      const refused = await answerItemFile(db(), store, { token, cookie: undefined, itemId: ref }, new Request("http://x/"));
      expect([refused.status, await refused.text()]).toEqual([503, "This document is not available just now."]);
      expect((await answerItemFile(db(), store, { token, cookie: undefined, itemId: deck }, new Request("http://x/"))).status).toBe(200);
      expect(network).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
    const room = (await roomById(db(), roomId))!;
    expect((await liveItems(db(), room)).map((i) => i.id)).toEqual([deck, ref]);
  });

  it("shows a doc, a PDF and an artifact to two invitees, each at a link of their own that arrives by mail", async () => {
    const home = await addItem(db(), w.owner, roomId, { pageId: w.artifact, version: "latest", isHome: true });
    const doc = await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    const deck = await addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest" });
    const willem = await invite(db(), w.owner, roomId, { name: "Willem de Klerk", email: "willem@apex.test", company: "Apex Rigging", send: true });
    const zia = await invite(db(), w.owner, roomId, { name: "Zia Naidoo", email: "zia@apex.test", send: true });
    await deliver();
    const tw = linkIn(mailTo("willem@apex.test")!.text)!;
    const tz = linkIn(mailTo("zia@apex.test")!.text)!;
    expect(mailTo("willem@apex.test")!.subject).toContain("Apex Rigging: the proposal");
    expect(tw).not.toBe(tz);
    expect(new URL(willem.link).pathname).toBe(`/r/${tw}/`);
    expect(new URL(zia.link).pathname).toBe(`/r/${tz}/`);
    // Only digests are kept.
    const rows = await db().select({ hash: invitees.tokenHash }).from(invitees).where(eq(invitees.roomId, roomId));
    expect(rows.map((r) => r.hash)).not.toContain(tw);

    for (const t of [tw, tz]) {
      const v = await visitRoom(db(), t, undefined);
      if (v.step !== "open") throw new Error(v.step);
      const views = await Promise.all((await liveItems(db(), v.room)).map((i) => itemView(db(), v.room, v.reader, i)));
      expect(views.map((x) => [x.item.id, x.state])).toEqual([[home, "open"], [doc, "open"], [deck, "open"]]);
      expect(views.map((x) => x.state === "open" && x.page.kind)).toEqual(["artifact", "doc", "file"]);
      expect((await answerItemFile(db(), store, { token: t, cookie: undefined, itemId: deck }, new Request("http://x/"))).status).toBe(200);
    }
  });

  it("sends an invitation again when asked: each send is a mail of its own, and one send queued twice is one mail", async () => {
    const [willem] = (await inviteMany(db(), w.owner, roomId, "Willem <willem@apex.test>")).added;
    const inviteJobs = async () => (await db().select({ payload: jobOutbox.payload }).from(jobOutbox).where(eq(jobOutbox.kind, "library.deliver.email.room-invite"))).filter((j) => j.payload.inviteeId === willem!.id);
    const first = new Date("2026-11-24T11:45:00Z");
    expect(await sendInvitations(db(), w.owner, roomId, [willem!.id], first)).toEqual({ sent: [willem!.name], skipped: [] });
    await deliver();
    // Sent again later from the People list: the link they already hold, mailed again.
    expect(await sendInvitations(db(), w.owner, roomId, [willem!.id], new Date("2026-11-24T13:16:00Z"))).toEqual({ sent: [willem!.name], skipped: [] });
    await deliver();
    expect(await inviteJobs()).toHaveLength(2);
    const toWillem = mails.filter((m) => m.to.includes("willem@apex.test"));
    expect(toWillem).toHaveLength(2);
    expect(linkIn(toWillem[1]!.text)).toBe(linkIn(toWillem[0]!.text));
    // The first send queued again, at its own moment, is not a third mail.
    await sendInvitations(db(), w.owner, roomId, [willem!.id], first);
    await deliver();
    expect(await inviteJobs()).toHaveLength(2);
    expect(mails.filter((m) => m.to.includes("willem@apex.test"))).toHaveLength(2);
  });

  it("revokes one link at a time: the other still opens, and a revoked one is the 404 everyone gets", async () => {
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    const a = await invite(db(), w.owner, roomId, { name: "A", email: "a@apex.test", send: false });
    const b = await invite(db(), w.owner, roomId, { name: "B", email: "b@apex.test", send: false });
    await revokeInvitee(db(), w.owner, a.inviteeId);
    expect((await visitRoom(db(), a.link.split("/").filter(Boolean).pop()!, undefined)).step).toBe("gone");
    expect((await visitRoom(db(), b.link.split("/").filter(Boolean).pop()!, undefined)).step).toBe("open");
  });

  it("a blocked domain always wins; an allowed one lets people invite themselves after a code to their address", async () => {
    const early = await invite(db(), w.owner, roomId, { name: "Early", email: "early@later-blocked.test", send: false });
    await updateRoomSettings(db(), w.owner, roomId, settings({ allowedDomains: "apex.test", blockedDomains: "rival.test\nlater-blocked.test", selfInvite: true }));
    await expect(invite(db(), w.owner, roomId, { name: "Rival", email: "spy@rival.test", send: false })).rejects.toThrow(/blocked/);
    expect((await visitRoom(db(), early.link.split("/").filter(Boolean).pop()!, undefined)).step).toBe("gone");

    const room = (await roomById(db(), roomId))!;
    const scope = { kind: "room" as const, roomId, inviteeId: null, organisationId: w.org.id };
    expect(await db().transaction((tx) => requestCodeIn(tx, scope, "jo@mail.apex.test"))).toMatchObject({ ok: true });
    await deliver();
    const code = codeIn(mailTo("jo@mail.apex.test")!.text)!;
    expect(await checkCodeIn(db(), scope, "jo@mail.apex.test", "000000" === code ? "111111" : "000000")).toMatchObject({ ok: false, reason: "wrong" });
    expect(await checkCodeIn(db(), scope, "jo@mail.apex.test", code)).toMatchObject({ ok: true, email: "jo@mail.apex.test" });
    const joined = await db().transaction((tx) => joinRoom(tx, room, "jo@mail.apex.test", "Jo Apex"));
    if (!joined.ok) throw new Error(joined.message);
    expect(joined.invitee).toMatchObject({ selfInvited: true, email: "jo@mail.apex.test", invitedBy: null });
    expect((await visitRoom(db(), joined.token, undefined)).step).toBe("open");
    await deliver();
    expect(linkIn(mailTo("jo@mail.apex.test")!.text)).toBe(joined.token);
    expect(await db().select({ kind: roomEvents.kind }).from(roomEvents).where(eq(roomEvents.roomId, roomId))).toContainEqual({ kind: "self-invited" });
    // Not at an allowed domain, or at a blocked one: not let in.
    for (const no of ["someone@elsewhere.test", "spy@rival.test"]) expect(await db().transaction((tx) => joinRoom(tx, room, no, "No"))).toMatchObject({ ok: false });
    // Already in: told to use the invitation. Revoked: the join link does not undo it.
    expect(await db().transaction((tx) => joinRoom(tx, room, "jo@mail.apex.test", "Jo"))).toMatchObject({ ok: false, message: expect.stringContaining("already invited") });
    await revokeInvitee(db(), w.owner, joined.invitee.id);
    expect(await db().transaction((tx) => joinRoom(tx, room, "jo@mail.apex.test", "Jo"))).toMatchObject({ ok: false, message: expect.stringContaining("not open to that address") });
  });

  it("asks for a code to the invitee's own address on every visit, when the room says so", async () => {
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
    const made = await invite(db(), w.owner, roomId, { name: "Willem", email: "willem@apex.test", send: false });
    const token = made.link.split("/").filter(Boolean).pop()!;
    await updateRoomSettings(db(), w.owner, roomId, settings({ verifyEveryVisit: true }));
    const v = await visitRoom(db(), token, undefined);
    expect(v).toMatchObject({ step: "verify", masked: "w•••@apex.test" });
    const scope = { kind: "room" as const, roomId, inviteeId: made.inviteeId, organisationId: w.org.id };
    expect(await db().transaction((tx) => requestCodeIn(tx, scope, "willem@apex.test"))).toMatchObject({ ok: true });
    await deliver();
    const code = codeIn(mailTo("willem@apex.test")!.text)!;
    expect(mailTo("willem@apex.test")!.subject).toContain("Apex Rigging: the proposal");
    expect(await checkCodeIn(db(), scope, "willem@apex.test", code)).toMatchObject({ ok: true });
    const cookie = await passStepIn(db(), scope, roomPath(token), undefined, { email: "willem@apex.test" });
    expect(cookie.options).toMatchObject({ path: `/r/${token}`, httpOnly: true, sameSite: "strict" });
    expect((await visitRoom(db(), token, cookie.value)).step).toBe("open");
    // Another visit (no cookie) asks again; another invitee's visit does not open this one.
    expect((await visitRoom(db(), token, undefined)).step).toBe("verify");
    const other = await invite(db(), w.owner, roomId, { name: "Zia", email: "zia@apex.test", send: false });
    expect((await visitRoom(db(), other.link.split("/").filter(Boolean).pop()!, cookie.value)).step).toBe("verify");
  });

  it("controls: downloads off refuses the download, and a stamped PDF names the visitor on every page", async () => {
    const deck = await addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest" });
    const made = await invite(db(), w.owner, roomId, { name: "Willem", email: "willem@apex.test", send: false });
    const token = made.link.split("/").filter(Boolean).pop()!;
    await updateItem(db(), w.owner, deck, itemSettings({ title: "The deck", slug: "the-deck", downloadAlias: "deck.pdf", downloadName: "Apex deck.pdf", watermark: true, print: false }));
    const res = await answerDownload(db(), store, { token, cookie: undefined, name: "deck.pdf" }, new Request("http://x/"), true);
    expect(res.status).toBe(200);
    const pdf = await getDocumentProxy(new Uint8Array(await res.arrayBuffer()));
    const { text } = await extractText(pdf, { mergePages: false });
    expect(text).toHaveLength(2);
    for (const page of text as string[]) expect(page).toContain("willem@apex.test");
    // The preview is stamped too: the bytes a viewer is sent name the visitor.
    const preview = await answerItemFile(db(), store, { token, cookie: undefined, itemId: deck }, new Request("http://x/"));
    const shown = await extractText(await getDocumentProxy(new Uint8Array(await preview.arrayBuffer())), { mergePages: true });
    expect(shown.text).toContain("willem@apex.test");

    await updateItem(db(), w.owner, deck, itemSettings({ title: "The deck", slug: "the-deck", downloadAlias: "deck.pdf", downloadName: "Apex deck.pdf", downloads: false }));
    expect((await answerDownload(db(), store, { token, cookie: undefined, name: "deck.pdf" }, new Request("http://x/"), true)).status).toBe(404);
    expect((await answerItemFile(db(), store, { token, cookie: undefined, itemId: deck }, new Request("http://x/?download=1"))).status).toBe(404);
  });

  it("wears its own look: the organisation's brand, set by hand, or Library's own when no brand is set", async () => {
    const room = (await roomById(db(), roomId))!;
    expect(await lookOf(db(), room)).toMatchObject({ source: "org", accent: null, unset: true });
    await db().insert(brands).values({ organisationId: w.org.id, accent: "#ffd400", updatedBy: w.owner.id });
    const branded = await lookOf(db(), room);
    expect(branded.accent).toEqual(deriveAccent("#ffd400"));
    expect(branded.accent!.contrast.ink).toBeGreaterThanOrEqual(4.5);
    await setRoomLook(db(), w.owner, roomId, { source: "manual", accent: "#2f7a6c" });
    expect((await lookOf(db(), (await roomById(db(), roomId))!)).accent!.source).toBe("#2f7a6c");
    await setRoomLook(db(), w.owner, roomId, { source: "fennec", accent: "" });
    expect(await lookOf(db(), (await roomById(db(), roomId))!)).toMatchObject({ source: "fennec", unset: true, accent: null });
  });

  it("closes on its expiry: every link then says so, naming only the organisation", async () => {
    const made = await invite(db(), w.owner, roomId, { name: "Willem", email: "willem@apex.test", send: false });
    await updateRoomSettings(db(), w.owner, roomId, settings({ expiresOn: "2020-01-01" }));
    expect(await visitRoom(db(), made.link.split("/").filter(Boolean).pop()!, undefined)).toMatchObject({ step: "closed", organisation: expect.any(String) });
  });
});
