import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { pages, spaceMembers, versions } from "@/lib/db/schema";
import { volumeStore } from "@/lib/files/store";
import { downloadByLink, mintDownload } from "@/lib/files/transfer";
import type { Viewer } from "@/lib/spaces/access";
import { PNG_BYTES, seedArtifact } from "@/lib/test/artifacts";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { folderBytes, folderZip, heldFromAgents, readableArtifactFolder, serveFolder } from "./download";
import { saveArtifact } from "./write";
import { unpackArtifact } from "./zip";

/**
 * An interactive page handed back as its folder (§10), on a file page's rules (§7.5, §16.4, §17): whoever reads the
 * page gets back, as a zip, exactly the files the version holds; someone who cannot read it gets nothing, answered
 * as for a page that does not exist; a link works once, and not after its person has lost the page; an agent is
 * never handed a version flagged for a credential, nor one holding a file no scan has read; and a page in the trash
 * hands nothing back.
 */
const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-artifact-download-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));
const SECRET = "Northwind term sheet";
const TOKEN = "ghp_Q7v2Kx9LmZ4pR8tY3wN6bJ1cH5dF0gSaEe2U"; // a GitHub token's shape, flagged by the shared scanner
const LIMITS = { maxBytes: 50 * 1024 * 1024, maxFiles: 500 };
const tokenOf = (url: string) => url.split("/api/transfer/")[1]!;

const html = (n: number) => `<!doctype html><link rel="stylesheet" href="css/site.css"><h1>${SECRET}, v${n}</h1><img src="media/big.png"><audio src="media/chime.mp3"></audio><script src="app.js"></script>`;
const FILES = [
  { path: "css/site.css", bytes: Buffer.from('@font-face { font-family: "A"; src: url(../fonts/a.woff2); }\nh1 { color: navy; }\n') },
  { path: "media/big.png", bytes: Buffer.concat([PNG_BYTES, Buffer.alloc(300 * 1024, 7)]) },
  // The first bytes of a font and of a sound, which is what tells them from text.
  { path: "fonts/a.woff2", bytes: Buffer.concat([Buffer.from("774f463200010000", "hex"), Buffer.alloc(64, 1)]) },
  { path: "media/chime.mp3", bytes: Buffer.concat([Buffer.from("fffb9064", "hex"), Buffer.alloc(413, 0)]) },
  { path: "app.js", bytes: Buffer.from("document.title = 'ready';\n") },
];

let organisationId: string;
let owner: Viewer;
let reader: Viewer;
let agent: Viewer;
let outsiders: Array<[string, Viewer]>;
let pageId: string;
let spaceId: string;

const linkFor = (who: Viewer, kind: "person" | "agent", version: number) => mintDownload(db(), { actor: { id: who.id, kind }, organisationId, pageId, version });

async function unzip(zip: AsyncIterable<Uint8Array> | Buffer) {
  const parts: Buffer[] = [];
  if (Buffer.isBuffer(zip)) parts.push(zip);
  else for await (const chunk of zip) parts.push(Buffer.from(chunk));
  const back = await unpackArtifact(Buffer.concat(parts), LIMITS);
  if ("ok" in back) throw new Error(back.message);
  return back;
}

beforeAll(async () => {
  const org = await seedOrg();
  organisationId = org.id;
  owner = await seedPerson(org);
  reader = await seedPerson(org);
  agent = await seedPerson(org, { kind: "agent" });
  const member = await seedPerson(org);
  const admin = await seedPerson(org, { role: "admin" });
  const foreign = await seedPerson(await seedOrg(), { role: "admin" });
  outsiders = [["a member without a row", member], ["the organisation's admin", admin], ["another organisation's admin", foreign]];
  const space = await seedSpace(org, { name: `${SECRET} space`, visibility: "private", members: [[owner.id, "manage"], [reader.id, "read"], [agent.id, "read"]] });
  spaceId = space.id;
  const saved = await seedArtifact(owner, space.id, { title: `${SECRET}: a "shop" / v`, html: html(1), files: FILES }, { store });
  pageId = saved.pageId;
  // The second version brings only its HTML, and keeps the first one's files.
  const next = await saveArtifact({ actor: { id: owner.id, kind: "person" }, viewer: owner, target: { pageId, baseVersion: 1 }, html: html(2), channel: "editor" }, { store });
  if (!next.ok) throw new Error(next.message);
});

describe("an interactive page's folder", () => {
  it("comes back as the files each version holds, at their paths", async () => {
    for (const n of [1, 2]) {
      const folder = await readableArtifactFolder(db(), reader, pageId, n);
      expect(folder?.fileName).toBe(`${SECRET} a shop v v${n}.zip`);
      // A picture, a font and a sound have no text to read: nothing here is held from an agent.
      expect(folder?.unread).toEqual([]);
      expect(folderBytes(folder!.version)).toBe(Buffer.byteLength(html(n)) + FILES.reduce((sum, f) => sum + f.bytes.length, 0));
      const back = await unzip(folderZip(store, folder!.version));
      expect(back.html).toBe(html(n));
      expect(back.files.map((f) => f.path).sort()).toEqual(FILES.map((f) => f.path).sort());
      for (const f of FILES) expect(back.files.find((b) => b.path === f.path)!.bytes.equals(f.bytes), f.path).toBe(true);
    }
    expect(await readableArtifactFolder(db(), reader, pageId, 3)).toBeNull();
  });

  it("is sent as a download, never shown", async () => {
    const folder = await readableArtifactFolder(db(), owner, pageId, 2);
    const res = serveFolder(store, folder!);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect((await unzip(Buffer.from(await res.arrayBuffer()))).html).toBe(html(2));
  });

  it("is nothing to someone who cannot read its page, answered as for a missing one", async () => {
    for (const [who, v] of outsiders) {
      expect(await readableArtifactFolder(db(), v, pageId, 1), who).toBeNull();
      const minted = await mintDownload(db(), { actor: { id: v.id, kind: "person" }, organisationId: v.organisationId, pageId, version: 1 });
      expect(minted, who).toMatchObject({ ok: false, reason: "not-found" });
      expect(JSON.stringify(minted)).not.toContain(SECRET);
    }
  });

  it("travels by a link that works once", async () => {
    const minted = await linkFor(reader, "person", 1);
    if (!minted.ok) throw new Error(minted.message);
    const got = await downloadByLink(db(), tokenOf(minted.url));
    if (!got || !("folder" in got)) throw new Error("the link gave no folder");
    expect((await unzip(folderZip(store, got.folder.version))).html).toBe(html(1));
    expect(await downloadByLink(db(), tokenOf(minted.url))).toBeNull();
    // A version the page does not have is no link at all.
    expect(await linkFor(reader, "person", 9)).toMatchObject({ ok: false, reason: "not-found" });
  });

  it("is held from an agent while its version may hold a credential", async () => {
    const flagged = await saveArtifact({ actor: { id: owner.id, kind: "person" }, viewer: owner, target: { pageId, baseVersion: 2 }, html: `${html(3)}<!-- ${TOKEN} -->`, channel: "editor" }, { store });
    expect(flagged).toMatchObject({ ok: true, version: 3, credentialFlagged: true });
    expect(await linkFor(agent, "agent", 3)).toMatchObject({ ok: false, reason: "flagged" });
    expect(await linkFor(reader, "person", 3)).toMatchObject({ ok: true });

    // Flagged after the link was made: decided again when it is used.
    const early = await linkFor(agent, "agent", 1);
    if (!early.ok) throw new Error(early.message);
    await db().update(versions).set({ credentialFlagged: true }).where(and(eq(versions.pageId, pageId), eq(versions.number, 1)));
    expect(await downloadByLink(db(), tokenOf(early.url))).toBeNull();
    await db().update(versions).set({ credentialFlagged: false }).where(and(eq(versions.pageId, pageId), eq(versions.number, 1)));
    const clean = await linkFor(agent, "agent", 1);
    if (!clean.ok) throw new Error(clean.message);
    expect(await downloadByLink(db(), tokenOf(clean.url))).toMatchObject({ folder: { version: { number: 1 } } });
  });

  it("is held from an agent when a file in it is text under a picture's name, which no scan read", async () => {
    // A save scans the files that are text by their kind; this one's name says picture and its bytes say text.
    const saved = await seedArtifact(owner, spaceId, { title: "Notes as a picture", html: '<img src="media/notes.png"><img src="media/real.png">', files: [{ path: "media/notes.png", bytes: Buffer.from(`deploy key: ${TOKEN}\n`) }, { path: "media/real.png", bytes: PNG_BYTES }] }, { store });
    expect(saved.credentialFlagged).toBe(false);
    const folder = await readableArtifactFolder(db(), reader, saved.pageId, 1);
    expect(folder?.unread).toEqual(["media/notes.png"]);
    expect(heldFromAgents(folder!)).toBe(true);
    // A person still has it; an agent's link is refused when it is used.
    const person = await mintDownload(db(), { actor: { id: reader.id, kind: "person" }, organisationId, pageId: saved.pageId, version: 1 });
    if (!person.ok) throw new Error(person.message);
    expect(await downloadByLink(db(), tokenOf(person.url))).toMatchObject({ folder: { unread: ["media/notes.png"] } });
    const forAgent = await mintDownload(db(), { actor: { id: agent.id, kind: "agent" }, organisationId, pageId: saved.pageId, version: 1 });
    if (!forAgent.ok) throw new Error(forAgent.message);
    expect(await downloadByLink(db(), tokenOf(forAgent.url))).toBeNull();
  });

  it("hands an agent the files a page cannot use when a scan read them, and holds a folder with one it could not", async () => {
    const files = [
      { path: "README.md", bytes: Buffer.from("# How to run it\n") },
      { path: "data/tour.json", bytes: Buffer.from('{"steps":[]}') },
      { path: "bin/tool", bytes: Buffer.from([0, 255, 254, 1, 2, 3]) },
    ];
    const clean = await seedArtifact(owner, spaceId, { title: "A folder", html: "<p>hi</p>", files }, { store });
    const folder = await readableArtifactFolder(db(), reader, clean.pageId, 1);
    expect(folder?.unread).toEqual([]);
    expect(heldFromAgents(folder!)).toBe(false);
    expect((await unzip(folderZip(store, folder!.version))).files.map((f) => f.path).sort()).toEqual(["README.md", "bin/tool", "data/tour.json"]);

    // A document or a program among them is read like the rest (its bytes hold what a scan would find), so it holds
    // nothing back; a file over the size a scan reads was not read, and that holds the folder from an agent.
    const withMore = [...files, { path: "spec.pdf", bytes: Buffer.from("%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n1 0 obj\n<<>>\nendobj\n", "latin1") }, { path: "app.wasm", bytes: Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]) }];
    const read = await seedArtifact(owner, spaceId, { title: "A folder with more", html: "<p>hi</p>", files: withMore }, { store });
    expect((await readableArtifactFolder(db(), reader, read.pageId, 1))?.unread).toEqual([]);
    const held = await seedArtifact(owner, spaceId, { title: "A folder with too much", html: "<p>hi</p>", files: [...withMore, { path: "data/big.csv", bytes: Buffer.alloc(10 * 1024 * 1024 + 1, "a,b\n") }] }, { store });
    const more = await readableArtifactFolder(db(), reader, held.pageId, 1);
    expect(more?.unread).toEqual(["data/big.csv"]);
    expect(heldFromAgents(more!)).toBe(true);
  });

  it("leaves out of the zip a path that would stand in for the page or climb out of the folder", async () => {
    // No save writes such a path; an archive restored by hand could.
    const folder = await readableArtifactFolder(db(), owner, pageId, 2);
    const odd = [...folder!.version.assets, { ...folder!.version.assets[0]!, path: "index.html" }, { ...folder!.version.assets[0]!, path: "a/../../up.css" }, { ...folder!.version.assets[0]!, path: "/abs.css" }];
    const back = await unzip(folderZip(store, { ...folder!.version, assets: odd }));
    expect(back.html).toBe(html(2));
    expect(back.files.map((f) => f.path).sort()).toEqual(FILES.map((f) => f.path).sort());
  });

  it("is taken away with the page: a lost right, then the trash", async () => {
    const minted = await linkFor(reader, "person", 2);
    if (!minted.ok) throw new Error(minted.message);
    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, reader.id)));
    expect(await downloadByLink(db(), tokenOf(minted.url))).toBeNull();
    expect(await readableArtifactFolder(db(), reader, pageId, 2)).toBeNull();
    expect(await linkFor(reader, "person", 2)).toMatchObject({ ok: false, reason: "not-found" });

    const mine = await linkFor(owner, "person", 2);
    if (!mine.ok) throw new Error(mine.message);
    await db().update(pages).set({ trashedAt: new Date() }).where(eq(pages.id, pageId));
    expect(await readableArtifactFolder(db(), owner, pageId, 2)).toBeNull();
    expect(await downloadByLink(db(), tokenOf(mine.url))).toBeNull();
  });
});
