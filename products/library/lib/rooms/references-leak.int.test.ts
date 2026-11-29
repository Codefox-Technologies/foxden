/**
 * §17's room list for references (phase 4; docs/room-references.md), against the database: what another product's
 * document a room shows reaches only a live invitee of that room, its gate permitting, and only through the source's
 * own say on this view. Visitors of other rooms and other organisations, a revoked invitee, a closed room, a shut
 * gate, a removed item, an allow already past its time and an allow pointing anywhere but the document's own file:
 * none of them is served a byte, and most of them are never even asked about. Nothing a reference serves reaches the
 * file store, and nothing it was handed (a grant, a file URL) is written down.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { count, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { blobs, blobRefs, rooms } from "@/lib/db/schema";
import { volumeStore } from "@/lib/files/store";
import { seedReferenceWorld, proveAddress, type ReferenceWorld } from "@/lib/test/reference-sources";
import { itemById, itemView } from "./deliver";
import { answerDownload, answerItemFile } from "./http";
import { invite, revokeInvitee } from "./invitees";
import { removeItem, updateItem, type ItemSettings } from "./items";
import { addReference } from "./references/add";
import { askReference } from "./references/deliver";
import { createRoom } from "./rooms";
import { asBefore0096 } from "@/lib/test/rooms";
import { openVisit } from "./visitor";

vi.hoisted(() => {
  process.env.FENNEC_ORIGIN = "https://crm.references.test";
  process.env.LIBRARY_FENNEC_SECRET = "library-fennec-pair-secret-for-references-0123456789";
  process.env.CORSAC_ORIGIN = "https://sign.references.test";
  process.env.LIBRARY_CORSAC_SECRET = "library-corsac-pair-secret-for-references-0123456789";
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.references.test";
  process.env.CODEFOX_AUTH_FEED_SECRET = "library-feed-secret-for-references-0123456789";
});

const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-references-leak-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

let w: ReferenceWorld;
let fennec: string;
let corsac: string;

const tokenOf = (link: string) => link.split("/").filter(Boolean).pop()!;
const fileOf = (itemId: string, token: string, query = "") => answerItemFile(db(), store, { token, cookie: undefined, itemId }, new Request(`http://x/${query}`));
const itemSettings = (over: Partial<ItemSettings> & { title: string; slug: string }): ItemSettings => ({ summary: "", aliases: "", downloadAlias: "", downloadName: "", downloads: true, watermark: false, print: true, gated: false, isHome: false, ...over });
const asked = () => w.fake.state.asks.length;

beforeEach(async () => {
  w = await seedReferenceWorld({ store });
  vi.stubGlobal("fetch", w.fake.fetch);
  fennec = await addReference(db(), w.owner, w.roomId, { app: "fennec", documentId: w.proposal.id }, w.fake.deps());
  corsac = await addReference(db(), w.owner, w.roomId, { app: "corsac", documentId: w.nda.id }, w.fake.deps());
  await proveAddress(w.tokens.willem);
});
afterEach(() => vi.unstubAllGlobals());

describe("who is never served, and never asked about", () => {
  it("a visitor of another room in the same organisation: the item is not in their room", async () => {
    const other = await asBefore0096(await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Other", preparedFor: null }));
    const token = tokenOf((await invite(db(), w.owner, other, { name: "Willem de Klerk", email: "willem@apex.test", send: false })).link);
    for (const item of [fennec, corsac]) {
      expect((await fileOf(item, token)).status).toBe(404);
      expect((await fileOf(item, token, "?download=1")).status).toBe(404);
      const v = (await openVisit(db(), token, undefined))!;
      expect(await itemById(db(), v.room, item)).toBeNull();
    }
    expect(asked()).toBe(0);
    expect(w.fake.state.served).toEqual([]);
  });

  it("a visitor of another organisation's room", async () => {
    const elsewhere = await seedReferenceWorld({ store, sources: w.fake });
    for (const item of [fennec, corsac]) expect((await fileOf(item, elsewhere.tokens.willem)).status).toBe(404);
    expect(asked()).toBe(0);
  });

  it("a revoked invitee, a closed room and a removed item", async () => {
    const zia = (await openVisit(db(), w.tokens.zia, undefined))!.invitee.id;
    await revokeInvitee(db(), w.owner, zia);
    expect((await fileOf(corsac, w.tokens.zia)).status).toBe(404);
    await removeItem(db(), w.owner, fennec);
    expect((await fileOf(fennec, w.tokens.willem)).status).toBe(404);
    await db().update(rooms).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(rooms.id, w.roomId));
    expect((await fileOf(corsac, w.tokens.willem)).status).toBe(404);
    expect(asked()).toBe(0);
    expect(w.fake.state.served).toEqual([]);
  });

  it("a closed gate: a gated reference is its title and summary alone, and its source is not asked", async () => {
    await updateItem(db(), w.owner, corsac, itemSettings({ title: "The NDA", slug: "the-nda", summary: "Signed by both.", gated: true }));
    const v = (await openVisit(db(), w.tokens.willem, undefined))!;
    expect(await itemView(db(), v.room, v.reader, (await itemById(db(), v.room, corsac))!)).toMatchObject({ state: "locked" });
    expect((await fileOf(corsac, w.tokens.willem)).status).toBe(404);
    expect((await fileOf(corsac, w.tokens.willem, "?download=1")).status).toBe(404);
    await updateItem(db(), w.owner, corsac, itemSettings({ title: "The NDA", slug: "the-nda", gated: true, downloadAlias: "nda.pdf", downloadName: "NDA.pdf" }));
    expect((await answerDownload(db(), store, { token: w.tokens.willem, cookie: undefined, name: "nda.pdf" }, new Request("http://x/"), true)).status).toBe(404);
    expect(asked()).toBe(0);
  });
});

describe("what the source hands over is used once, as it is, or not at all", () => {
  it("an allow already past its time is a no, and nothing is fetched", async () => {
    w.fake.state.allowMs = { fennec: -1000, corsac: -1000 };
    for (const item of [fennec, corsac]) {
      const res = await fileOf(item, w.tokens.willem);
      expect(res.status).toBe(503);
    }
    const v = (await openVisit(db(), w.tokens.willem, undefined))!;
    const view = await itemView(db(), v.room, v.reader, (await itemById(db(), v.room, corsac))!);
    expect(view.state === "reference" && (await askReference(db(), v, view.reference))).toEqual({ ok: false, code: "expired" });
    expect(w.fake.state.served).toEqual([]);
  });

  it("an allow pointing anywhere but the reference's own file on its source's origin is not followed", async () => {
    const elsewhere = [
      (u: URL) => `https://elsewhere.test${u.pathname}${u.search}`,
      (u: URL) => `${u.origin}/api/files/dcv_0someoneelses`,
      (u: URL) => `${u.origin}/api/suite/library/files/doc_SomeoneElse1${u.search}`,
    ];
    for (const rewrite of elsewhere) {
      const followed: string[] = [];
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input instanceof Request ? input.url : input));
        if (init?.method !== "POST") followed.push(url.toString());
        const res = await w.fake.fetch(input, init);
        if (init?.method !== "POST") return res;
        const body = (await res.json()) as { url?: string };
        return Response.json(body.url ? { ...body, url: rewrite(new URL(body.url)) } : body);
      });
      for (const item of [fennec, corsac]) expect((await fileOf(item, w.tokens.willem)).status).toBe(503);
      expect(followed).toEqual([]);
    }
    expect(w.fake.state.served).toEqual([]);
  });

  it("nothing a reference serves reaches the file store, and no grant or file URL is written down", async () => {
    const files = () => readdirSync(root, { recursive: true }).length;
    const before = { files: files(), blobs: (await db().select({ n: count() }).from(blobs))[0]!.n, refs: (await db().select({ n: count() }).from(blobRefs))[0]!.n };
    await updateItem(db(), w.owner, fennec, itemSettings({ title: "Apex proposal", slug: "apex-proposal", watermark: true }));
    for (const item of [fennec, corsac]) {
      expect((await fileOf(item, w.tokens.willem)).status).toBe(200);
      expect((await fileOf(item, w.tokens.willem, "?download=1")).status).toBe(200);
    }
    expect(w.fake.state.served).toHaveLength(4);
    expect({ files: files(), blobs: (await db().select({ n: count() }).from(blobs))[0]!.n, refs: (await db().select({ n: count() }).from(blobRefs))[0]!.n }).toEqual(before);
    const [written] = (await db().execute(sql`
      SELECT
        (SELECT count(*) FROM room_events WHERE data::text LIKE '%grant=%' OR data::text LIKE '%/api/files/%' OR data::text LIKE '%references.test%')::int AS events,
        (SELECT count(*) FROM audit WHERE detail::text LIKE '%grant=%' OR detail::text LIKE '%/api/files/%')::int AS audit
    `)) as unknown as Array<{ events: number; audit: number }>;
    expect(written).toEqual({ events: 0, audit: 0 });
  });
});
