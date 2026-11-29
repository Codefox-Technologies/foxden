/**
 * The visitor's address grammar (docs/rooms.md, "The address grammar"), which is the old data room's and
 * stays it for good, so every link it ever sent keeps resolving: the bare link's 301, an item's old
 * addresses with and without `.pdf`, an old address to the home, a live slug winning over an alias, a
 * download address, and the one 404 for every link that does not open, against the database.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { invitees, roomEvents, roomItems } from "@/lib/db/schema";
import { volumeStore } from "@/lib/files/store";
import { newId } from "@/lib/ids";
import { asBefore0096, seedRoomWorld, type RoomWorld } from "@/lib/test/rooms";
import { proxy } from "@/proxy";
import { parseAliases, roomRedirect, tokenHash, validDownloadAlias } from "./aliases";
import { answerDownload } from "./http";
import { invite, revokeInvitee } from "./invitees";
import { addItem, updateItem, type ItemSettings } from "./items";
import { createRoom, makeJoinLink, updateRoomSettings } from "./rooms";
import { visitRoom } from "./visitor";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-rooms-aliases-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

let w: RoomWorld;
let roomId: string;
let token: string;
let items: { home: string; doc: string; deck: string };

const tokenOf = (link: string) => link.split("/").filter(Boolean).pop()!;
const settings = (over: Partial<ItemSettings> & { title: string; slug: string }): ItemSettings => ({ summary: "", aliases: "", downloadAlias: "", downloadName: "", downloads: true, watermark: false, print: true, gated: false, isHome: false, ...over });

beforeEach(async () => {
  w = await seedRoomWorld({ store });
  roomId = await asBefore0096(await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Apex", preparedFor: null }));
  items = {
    home: await addItem(db(), w.owner, roomId, { pageId: w.artifact, version: "latest", isHome: true, title: "Welcome" }),
    doc: await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest", title: "Working with us" }),
    deck: await addItem(db(), w.owner, roomId, { pageId: w.deck, version: "latest", title: "The deck" }),
  };
  // The old room's MOVED table, as aliases: renamed pages to their items, cut ones to the home.
  await updateItem(db(), w.owner, items.doc, settings({ title: "Working with us", slug: "working-with-us", aliases: "how-we-work\npaper" }));
  await updateItem(db(), w.owner, items.home, settings({ title: "Welcome", slug: "welcome", aliases: "who-we-are\nwhat-we-do\nproducts", isHome: true }));
  await updateItem(db(), w.owner, items.deck, settings({ title: "The deck", slug: "our-work", aliases: "work-acme", downloadAlias: "deck.pdf", downloadName: "Northwind - Apex Rigging.pdf" }));
  token = tokenOf((await invite(db(), w.owner, roomId, { name: "Willem de Klerk", email: "willem@apex.test", send: false })).link);
});

const at = (p: string, method = "GET") => new NextRequest(`http://127.0.0.1:3480${p}`, { method, headers: { host: "127.0.0.1:3480" } });

describe("the bare link", () => {
  it("/r/<t> answers 301 to /r/<t>/ for a live link (dropping the query, as the old room did), and nothing for an unknown or revoked one", async () => {
    expect(await roomRedirect(db(), `/r/${token}`, "?asked=1")).toBe(`/r/${token}/`);
    const res = await proxy(at(`/r/${token}?asked=1`));
    expect(res.status).toBe(301);
    expect(new URL(res.headers.get("location")!).pathname).toBe(`/r/${token}/`);
    // HEAD reaches the home itself, as the old room's did.
    expect((await proxy(at(`/r/${token}`, "HEAD"))).status).not.toBe(301);
    expect(await roomRedirect(db(), "/r/AAAAAAAAAAAAAAAAAAAAAA", "")).toBeNull();
    expect(await roomRedirect(db(), `/r/${token}/`, "")).toBeNull();
    const [inv] = await db().select().from(invitees).where(eq(invitees.tokenHash, tokenHash(token)));
    await revokeInvitee(db(), w.owner, inv!.id);
    expect(await roomRedirect(db(), `/r/${token}`, "")).toBeNull();
    expect((await visitRoom(db(), token, undefined)).step).toBe("gone");
  });

  it("matches the old room's 22-character links by their digest, and its join link by its own", async () => {
    // What the old room minted: 16 random bytes, 22 characters of base64url.
    const legacy = randomBytes(16).toString("base64url");
    await db().insert(invitees).values({ id: newId("inv"), organisationId: w.org.id, roomId, tokenHash: tokenHash(legacy), legacyToken: true, name: "Zia", email: "zia@apex.test", invitedBy: w.owner.id });
    expect(await roomRedirect(db(), `/r/${legacy}`, "")).toBe(`/r/${legacy}/`);
    expect((await visitRoom(db(), legacy, undefined)).step).toBe("open");
    expect(await db().select({ t: invitees.tokenHash }).from(invitees).where(eq(invitees.tokenHash, legacy))).toEqual([]);

    await updateRoomSettings(db(), w.owner, roomId, { name: "Apex", preparedFor: "", contactEmail: "", expiresOn: "", verifyEveryVisit: false, allowedDomains: "apex.test", blockedDomains: "", selfInvite: true, retentionDays: "" });
    const join = tokenOf(await makeJoinLink(db(), w.owner, roomId));
    expect(await roomRedirect(db(), `/r/${join}`, "")).toBe(`/r/${join}/`);
    expect((await visitRoom(db(), join, undefined)).step).toBe("join");
    // Switched off, its link is forgotten: the same 404 as any other.
    await updateRoomSettings(db(), w.owner, roomId, { name: "Apex", preparedFor: "", contactEmail: "", expiresOn: "", verifyEveryVisit: false, allowedDomains: "apex.test", blockedDomains: "", selfInvite: false, retentionDays: "" });
    expect(await roomRedirect(db(), `/r/${join}`, "")).toBeNull();
    expect((await visitRoom(db(), join, undefined)).step).toBe("gone");
  });
});

describe("old addresses", () => {
  it("lead with 301 to the item, keeping the query string, with or without .pdf", async () => {
    expect(await roomRedirect(db(), `/r/${token}/doc/work-acme`, "?asked=1")).toBe(`/r/${token}/doc/our-work?asked=1`);
    expect(await roomRedirect(db(), `/r/${token}/doc/work-acme.pdf`, "")).toBe(`/r/${token}/doc/our-work`);
    expect(await roomRedirect(db(), `/r/${token}/doc/how-we-work`, "")).toBe(`/r/${token}/doc/working-with-us`);
    expect(await roomRedirect(db(), `/r/${token}/doc/paper.pdf`, "")).toBe(`/r/${token}/doc/working-with-us`);
    const res = await proxy(at(`/r/${token}/doc/how-we-work?asked=1`));
    expect(res.status).toBe(301);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname + loc.search).toBe(`/r/${token}/doc/working-with-us?asked=1`);
  });

  it("an address cut to the home goes to the home, and so does the home's own slug", async () => {
    expect(await roomRedirect(db(), `/r/${token}/doc/products`, "")).toBe(`/r/${token}/`);
    expect(await roomRedirect(db(), `/r/${token}/doc/who-we-are`, "?asked=1")).toBe(`/r/${token}/?asked=1`);
    expect(await roomRedirect(db(), `/r/${token}/doc/welcome`, "")).toBe(`/r/${token}/`);
  });

  it("a live item's own slug always wins over an alias, and is served, not redirected; its .pdf is a 404", async () => {
    // An alias that names another item's slug (as an import could leave it): the live slug wins.
    await db().update(roomItems).set({ aliases: ["our-work"] }).where(eq(roomItems.id, items.doc));
    expect(await roomRedirect(db(), `/r/${token}/doc/our-work`, "")).toBeNull();
    expect(await roomRedirect(db(), `/r/${token}/doc/working-with-us`, "")).toBeNull();
    expect(await roomRedirect(db(), `/r/${token}/doc/working-with-us.pdf`, "")).toBeNull();
    expect(await roomRedirect(db(), `/r/${token}/doc/never-was`, "")).toBeNull();
  });

  it("an unknown token learns nothing, and a removed item's old addresses stop leading anywhere", async () => {
    expect(await roomRedirect(db(), "/r/AAAAAAAAAAAAAAAAAAAAAA/doc/work-acme", "")).toBeNull();
    await db().update(roomItems).set({ removedAt: new Date() }).where(eq(roomItems.id, items.deck));
    expect(await roomRedirect(db(), `/r/${token}/doc/work-acme`, "")).toBeNull();
  });

  it("only what a page can hold is an old address, and a download address is never one of the room's own words", () => {
    expect(parseAliases("how-we-work\n/doc/paper.pdf, Security-And-Data")).toEqual({ ok: true, aliases: ["how-we-work", "paper", "security-and-data"] });
    expect(parseAliases("not an/address").ok).toBe(false);
    for (const ok of ["deck.pdf", "Northwind_deck-2.pdf"]) expect(validDownloadAlias(ok), ok).toBe(true);
    for (const bad of ["doc", "privacy", "file", "../x", "_s", ".pdf"]) expect(validDownloadAlias(bad), bad).toBe(false);
  });
});

describe("a download address", () => {
  it("downloads its item's file as an attachment named as the item says, and counts it; a HEAD counts nothing", async () => {
    const res = await answerDownload(db(), store, { token, cookie: undefined, name: "deck.pdf" }, new Request("http://x/"), true);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="Northwind - Apex Rigging.pdf"');
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
    const head = await answerDownload(db(), store, { token, cookie: undefined, name: "DECK.PDF" }, new Request("http://x/", { method: "HEAD" }), false);
    expect(head.status).toBe(200);
    const counted = await db().select().from(roomEvents).where(eq(roomEvents.roomId, roomId));
    expect(counted.filter((e) => e.kind === "download")).toHaveLength(1);
    expect(counted[0]).toMatchObject({ itemId: items.deck, data: { cut: "open", version: 1, via: "deck.pdf" } });
  });

  it("is the same 404 for a name that is not one, an unknown or revoked link, and an item with downloads off", async () => {
    const miss = (t: string, name: string) => answerDownload(db(), store, { token: t, cookie: undefined, name }, new Request("http://x/"), true);
    for (const r of [await miss(token, "nope.pdf"), await miss("AAAAAAAAAAAAAAAAAAAAAA", "deck.pdf"), await miss("healthcheck-not-a-token", "deck.pdf")]) {
      expect(r.status).toBe(404);
      expect(r.headers.get("content-type")).toMatch(/^text\/html/);
      expect(await r.text()).not.toMatch(/Apex|Northwind/);
    }
    await updateItem(db(), w.owner, items.deck, settings({ title: "The deck", slug: "our-work", downloadAlias: "deck.pdf", downloadName: "Northwind - Apex Rigging.pdf", downloads: false }));
    expect((await miss(token, "deck.pdf")).status).toBe(404);
  });
});
