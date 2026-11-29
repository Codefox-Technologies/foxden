import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { withPageLock } from "@/lib/doc/log";
import { audit, blobRefs, fileTexts, jobOutbox, spaces, versions, writeReceipts } from "@/lib/db/schema";
import { extractVersion } from "@/lib/files/extract";
import { spaceUsage } from "@/lib/files/quota";
import { volumeStore } from "@/lib/files/store";
import type { Viewer } from "@/lib/spaces/access";
import { PNG_BYTES, seedArtifact } from "@/lib/test/artifacts";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { memberFrame, reportFrame } from "./frames";
import { artifactVersion, readText } from "./read";
import { restoreArtifactVersion } from "./restore";
import { serveFrame } from "./serve";
import { saveArtifact, type SaveArtifactInput } from "./write";
import { unpackArtifact } from "./zip";
import { aiSuggestsIn } from "@/lib/test/space-types";

/**
 * Saving an artifact (design §10, §6.5, §16.4) and serving what was saved: its whole folder kept and referred to
 * like any version's files, a zip as the whole folder and anything else as an addition to it, its base version
 * named, its source and text files scanned, a retry answered once, and the stored version the same however many
 * readers are served it.
 */
const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-artifacts-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const KEY = ["ghp", "_", "aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE3fG5"].join("");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

let org: Org;
let owner: Viewer;
let reader: Viewer;
let space: { id: string };

const HTML = `<!doctype html><html><head><link rel="stylesheet" href="css/site.css"><script src="https://cdn.example.com/x.js"></script></head>
<body><section data-sec="intro"><h1>Hi <span data-reader-field="first_name">there</span> <span data-reader-field="shoe_size">?</span></h1><img src="img/logo.png"></section></body></html>`;
const CSS = ".hero { background: url(../img/hero.png) }";
const files = () => [
  { path: "css/site.css", bytes: Buffer.from(CSS) },
  { path: "img/logo.png", bytes: PNG_BYTES },
  { path: "img/hero.png", bytes: Buffer.concat([PNG_BYTES, Buffer.from("hero")]) },
  { path: "img/unused.png", bytes: Buffer.concat([PNG_BYTES, Buffer.from("unused")]) },
  { path: "notes.docx", bytes: Buffer.from("docx") },
];
const ALL = ["css/site.css", "img/hero.png", "img/logo.png", "img/unused.png", "notes.docx"];
const save = (over: Partial<SaveArtifactInput>) =>
  saveArtifact({ actor: { id: owner.id, kind: "person" }, viewer: owner, target: { spaceId: space.id, parentId: null, title: "Apex home" }, html: HTML, channel: "editor", ...over } as SaveArtifactInput, { store });
const frameRequest = (src: string) => new Request(src, { headers: { "sec-fetch-dest": "iframe" } });

beforeAll(async () => {
  org = await seedOrg();
  // Where AI only proposes: types that say suggest, as 0049 left every install already there.
  await aiSuggestsIn(org.id);
  owner = await seedPerson(org, { name: "Ada Lovelace" });
  reader = await seedPerson(org, { name: "Ben Bright" });
  space = await seedSpace(org, { visibility: "private", members: [[owner.id, "manage"], [reader.id, "read"]] });
});

describe("saving an artifact", () => {
  it("keeps its HTML and every file beside it, as references of its version, and says what it will not show", async () => {
    const saved = await save({ files: files() });
    if (!saved.ok) throw new Error(saved.message);
    expect(saved.version).toBe(1);
    expect(saved.sections).toEqual([{ id: "intro", title: "Hi there ?" }]);
    expect(saved.readerFields).toEqual(["first_name"]);
    expect(saved.unknownReaderFields).toEqual(["shoe_size"]);
    expect(saved.dropped).toEqual([{ ref: "https://cdn.example.com/x.js", why: "other-origin" }]);
    // The folder is the unit: a picture nothing names and a file of a type no page uses are kept with it.
    expect(saved.kept).toEqual(ALL);
    expect(saved.unnamed).toEqual([]);
    // A page that does not say it is an app is a sheet; one that does is shown in a window.
    expect(saved.frame).toBe("sheet");
    expect(await save({ html: '<!doctype html><html data-frame="window"><body><p>An app</p></body></html>' })).toMatchObject({ ok: true, frame: "window" });
    expect(saved.unused).toEqual([]);
    expect(saved.skipped).toEqual([]);
    expect(saved.credentialFlagged).toBe(false);

    const v = (await artifactVersion(db(), { organisationId: org.id, pageId: saved.pageId }, 1))!;
    expect(v.assets.map((a) => a.path)).toEqual(ALL);
    expect(v.assets.find((a) => a.path === "notes.docx")).toMatchObject({ category: "other", contentType: "application/octet-stream" });
    expect(await readText(store, v.entryHash)).toBe(HTML);
    const refs = await db().select({ hash: blobRefs.hash }).from(blobRefs).where(eq(blobRefs.versionId, v.id));
    expect(refs.map((r) => r.hash).sort()).toEqual([v.entryHash, ...v.assets.map((a) => a.hash)].sort());
    // Its files count toward the space's quota like any upload's.
    expect(await spaceUsage(db(), space.id)).toBeGreaterThanOrEqual(Buffer.byteLength(HTML) + CSS.length + PNG_BYTES.length);
  });

  it("carries the base version's files forward when only the HTML changes, and refuses a stale base", async () => {
    const first = await save({ files: files() });
    if (!first.ok) throw new Error(first.message);
    const edited = HTML.replace("Hi", "Hello");
    const second = await save({ target: { pageId: first.pageId, baseVersion: 1 }, html: edited });
    if (!second.ok) throw new Error(second.message);
    expect(second.version).toBe(2);
    const v2 = (await artifactVersion(db(), { organisationId: org.id, pageId: first.pageId }, 2))!;
    expect(v2.assets.map((a) => a.path)).toEqual(ALL);
    expect(second.kept).toEqual(ALL);

    const stale = await save({ target: { pageId: first.pageId, baseVersion: 1 }, html: edited });
    expect(stale).toMatchObject({ ok: false, reason: "stale-base", currentVersion: 2 });
    // A doc page is not an artifact's, and a reader writes nothing.
    const asReader = await saveArtifact({ actor: { id: reader.id, kind: "person" }, viewer: reader, target: { pageId: first.pageId, baseVersion: 2 }, html: edited, channel: "editor" }, { store });
    expect(asReader).toMatchObject({ ok: false, reason: "forbidden" });
  });

  it("takes a zip as the whole folder, and anything else as an addition to the folder", async () => {
    const first = await save({ files: files(), whole: true });
    if (!first.ok) throw new Error(first.message);
    const pathsOf = async (n: number) => (await artifactVersion(db(), { organisationId: org.id, pageId: first.pageId }, n))!.assets.map((a) => a.path);
    expect(await pathsOf(1)).toEqual(ALL);

    // A file given takes the place of the one at its path, a new one joins, and every other file stays.
    const logo = Buffer.concat([PNG_BYTES, Buffer.from("new logo")]);
    const added = await save({ target: { pageId: first.pageId, baseVersion: 1 }, files: [{ path: "img/logo.png", bytes: logo }, { path: "js/app.js", bytes: Buffer.from("1;") }, { path: "fonts/a.woff2", bytes: Buffer.from("font") }] });
    expect(added).toMatchObject({ ok: true, version: 2, kept: [...ALL, "fonts/a.woff2", "js/app.js"].sort(), unnamed: ["fonts/a.woff2", "js/app.js"] });
    const v2 = (await artifactVersion(db(), { organisationId: org.id, pageId: first.pageId }, 2))!;
    expect(v2.assets.find((a) => a.path === "img/logo.png")!.hash).toBe(sha(logo));

    // A zip is the whole folder: what it leaves out is gone, but for what the page still names (the stylesheet, and
    // through it the hero), which a zip of the HTML alone has always kept.
    const zipped = await save({ target: { pageId: first.pageId, baseVersion: 2 }, files: [{ path: "img/logo.png", bytes: logo }, { path: "README.md", bytes: Buffer.from("# Apex home\n") }], whole: true });
    expect(zipped).toMatchObject({ ok: true, version: 3, kept: ["README.md", "css/site.css", "img/hero.png", "img/logo.png"], unnamed: [], byPath: [] });
    // A picture the page names nowhere is kept, and its author is told it answers at its path all the same.
    const spare = await save({ target: { pageId: first.pageId, baseVersion: 3 }, files: [{ path: "media/spare.png", bytes: PNG_BYTES }, { path: "media/film.mp4", bytes: Buffer.from("film") }] });
    expect(spare).toMatchObject({ ok: true, version: 4, byPath: ["media/film.mp4", "media/spare.png"] });
    expect(await pathsOf(3)).toEqual(["README.md", "css/site.css", "img/hero.png", "img/logo.png"]);
    // The versions before keep what they held.
    expect(await pathsOf(2)).toEqual([...ALL, "fonts/a.woff2", "js/app.js"].sort());
    expect(await pathsOf(1)).toEqual(ALL);
  });

  it("restores a folder whole, the files no page uses included, and scans it again", async () => {
    const first = await save({ html: "<p>one</p>", files: [{ path: ".env", bytes: Buffer.from(`TOKEN=${KEY}\n`) }, { path: "README.md", bytes: Buffer.from("# Notes\n") }], whole: true });
    if (!first.ok) throw new Error(first.message);
    // A zip holding the page alone empties the folder.
    expect(await save({ target: { pageId: first.pageId, baseVersion: 1 }, html: "<p>two</p>", whole: true })).toMatchObject({ ok: true, version: 2, kept: [], credentialFlagged: false });
    const made = await withPageLock(db(), first.pageId, (tx) => restoreArtifactVersion(tx, store, { organisationId: org.id, pageId: first.pageId, actorId: owner.id, from: { number: 1 }, note: "Back to the first" }));
    expect(made.number).toBe(3);
    const v3 = (await artifactVersion(db(), { organisationId: org.id, pageId: first.pageId }, 3))!;
    expect(v3.assets.map((a) => a.path)).toEqual([".env", "README.md"]);
    expect(v3.credentialFlagged).toBe(true);
  });

  it("holds the folder, what it carries forward included, to the limit on its files", async () => {
    const first = await save({ html: "<p>one</p>", files: Array.from({ length: 300 }, (_, i) => ({ path: `data/${i}.json`, bytes: Buffer.from(`{"n":${i}}`) })) });
    if (!first.ok) throw new Error(first.message);
    const more = Array.from({ length: 300 }, (_, i) => ({ path: `more/${i}.json`, bytes: Buffer.from(`{"m":${i}}`) }));
    expect(await save({ target: { pageId: first.pageId, baseVersion: 1 }, html: "<p>two</p>", files: more })).toMatchObject({ ok: false, reason: "too-large" });
    // As the whole folder they fit: the first three hundred are gone.
    expect(await save({ target: { pageId: first.pageId, baseVersion: 1 }, html: "<p>two</p>", files: more, whole: true })).toMatchObject({ ok: true, version: 2 });
  });

  it("is answered as missing for someone who cannot read the space, and held to §8.3 over MCP", async () => {
    const stranger = await seedPerson(org);
    const refused = await saveArtifact({ actor: { id: stranger.id, kind: "person" }, viewer: stranger, target: { spaceId: space.id, parentId: null, title: "x" }, html: HTML, channel: "editor" }, { store });
    expect(refused).toMatchObject({ ok: false, reason: "not-found" });
    expect(await save({ channel: "mcp", mcpSessionId: "s1" })).toMatchObject({ ok: false, reason: "proposals-only" });
    await db().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, space.id));
    const ai = await save({ channel: "mcp", mcpSessionId: "s1", sourceCommit: COMMIT, cut: { cut: "open", audience: "Apex" } });
    await db().update(spaces).set({ aiWritesDirectly: false }).where(eq(spaces.id, space.id));
    if (!ai.ok) throw new Error(ai.message);
    const v = (await artifactVersion(db(), { organisationId: org.id, pageId: ai.pageId }, 1))!;
    expect(v.sourceCommit).toBe(COMMIT);
    expect(await save({ sourceCommit: "abc" })).toMatchObject({ ok: false, reason: "invalid-artifact" });
    expect(v.cut).toEqual({ cut: "open", audience: "Apex", otherCutPageId: null });
  });

  it("flags a credential in its HTML or in a script it uses, and never refuses it", async () => {
    const inHtml = await save({ html: `<p>token ${KEY}</p>` });
    expect(inHtml).toMatchObject({ ok: true, credentialFlagged: true });
    const inScript = await save({ html: '<script src="app.js"></script>', files: [{ path: "app.js", bytes: Buffer.from(`const t = "${KEY}";`) }] });
    expect(inScript).toMatchObject({ ok: true, credentialFlagged: true });
    // A file the page cannot use is read too, and stays flagged when it is carried forward.
    const inEnv = await save({ html: "<p>hi</p>", files: [{ path: ".env", bytes: Buffer.from(`TOKEN=${KEY}\n`) }, { path: "bin/tool", bytes: Buffer.from([0, 255, 254, 1, 2, 3]) }] });
    expect(inEnv).toMatchObject({ ok: true, credentialFlagged: true, kept: [".env", "bin/tool"] });
    const carriedOn = await save({ target: { pageId: (inEnv as { pageId: string }).pageId, baseVersion: 1 }, html: "<p>hello</p>" });
    expect(carriedOn).toMatchObject({ ok: true, version: 2, credentialFlagged: true });
    // Text is not always UTF-8: a file from a Windows machine, and one written as UTF-16.
    const latin1 = await save({ html: "<p>hi</p>", files: [{ path: "config.ini", bytes: Buffer.concat([Buffer.from("; caf"), Buffer.from([0xe9]), Buffer.from(`\ntoken=${KEY}\n`)]) }] });
    const utf16 = await save({ html: "<p>hi</p>", files: [{ path: "out.txt", bytes: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`token=${KEY}`, "utf16le")]) }] });
    expect([latin1, utf16]).toMatchObject([{ ok: true, credentialFlagged: true }, { ok: true, credentialFlagged: true }]);
    // A large file no page uses is not read, and does not hold the version: no page is ever sent it, and an agent
    // is held from it where the folder is handed back (download.ts).
    const large = await save({ html: "<p>hi</p>", files: [{ path: "README.md", bytes: Buffer.from("# Notes\n") }, { path: "data/big.json", bytes: Buffer.alloc(10 * 1024 * 1024 + 1, 32) }] });
    expect(large).toMatchObject({ ok: true, credentialFlagged: false });
    // The extractor reads the same files, so its later pass agrees with the save.
    for (const [saved, flagged] of [[inEnv, true], [latin1, true], [utf16, true], [large, false]] as const) {
      const [row] = await db().select({ id: versions.id }).from(versions).where(and(eq(versions.pageId, (saved as { pageId: string }).pageId), eq(versions.number, 1)));
      expect(await extractVersion(db(), store, row!.id), (saved as { pageId: string }).pageId).toMatchObject({ status: "scanned" });
      const [after] = await db().select({ flagged: versions.credentialFlagged }).from(versions).where(eq(versions.id, row!.id));
      expect(after!.flagged).toBe(flagged);
    }
    const flagged = await db().select({ kind: jobOutbox.kind }).from(jobOutbox).where(eq(jobOutbox.kind, "library.credential.flagged"));
    expect(flagged.length).toBeGreaterThanOrEqual(2);
    // The extractor reads it for search with the value taken out, and keeps the flag.
    const page = (inHtml as { pageId: string }).pageId;
    const [ver] = await db().select({ id: versions.id }).from(versions).where(eq(versions.pageId, page));
    expect(await extractVersion(db(), store, ver!.id)).toMatchObject({ status: "scanned" });
    const [text] = await db().select({ text: fileTexts.text }).from(fileTexts).where(eq(fileTexts.versionId, ver!.id));
    expect(text!.text).toContain("[credential removed]");
    expect(text!.text).not.toContain(KEY);
    const [after] = await db().select({ flagged: versions.credentialFlagged }).from(versions).where(eq(versions.id, ver!.id));
    expect(after!.flagged).toBe(true);
  });

  it("answers a retry from its receipt, and refuses the key for another write", async () => {
    const key = `k-${Date.now()}`;
    const a = await save({ idempotencyKey: key, files: files() });
    const b = await save({ idempotencyKey: key, files: files() });
    expect(a.ok && b.ok && b.replayed && b.pageId === a.pageId && b.version === a.version).toBe(true);
    expect(b).toMatchObject({ kept: ALL, unnamed: [] });
    // A receipt written before a save said what it kept, and before a zip was the whole folder, still answers its retry.
    const [receipt] = await db().select().from(writeReceipts).where(eq(writeReceipts.idempotencyKey, key));
    const { kept: _kept, unnamed: _unnamed, byPath: _byPath, ...old } = receipt!.result as Record<string, unknown>;
    await db().update(writeReceipts).set({ result: old }).where(eq(writeReceipts.idempotencyKey, key));
    expect(await save({ idempotencyKey: key, files: files(), whole: true })).toMatchObject({ ok: true, replayed: true, version: 1, kept: [], unnamed: [], byPath: [] });
    expect(await save({ idempotencyKey: key, html: "<p>else</p>" })).toMatchObject({ ok: false, reason: "idempotency-key-reused" });
  });
});

describe("serving what was saved", () => {
  it("is the frame's one use, for the member it was minted for, and the stored version never changes", async () => {
    const saved = await save({ files: files() });
    if (!saved.ok) throw new Error(saved.message);
    const v = (await artifactVersion(db(), { organisationId: org.id, pageId: saved.pageId }, 1))!;
    const before = sha(await readText(store, v.entryHash));

    const bodies: string[] = [];
    const nonces: string[] = [];
    for (const who of [owner, reader]) {
      const frame = await memberFrame(db(), who, saved.pageId, { version: 1 });
      if (!frame.ok) throw new Error(frame.message);
      const res = await serveFrame(db(), store, frame.token, "app", frameRequest(frame.src));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-security-policy")).toContain("sandbox allow-scripts allow-forms");
      const body = await res.text();
      // Each answer has a nonce of its own: the one its second policy names, on every script it serves.
      const nonce = /, script-src-elem 'nonce-([A-Za-z0-9_-]{22})'$/.exec(res.headers.get("content-security-policy")!)?.[1];
      expect(nonce).toBeDefined();
      expect(nonces).not.toContain(nonce);
      nonces.push(nonce!);
      expect(body).toContain(`<script nonce="${nonce}">(function () {`);
      expect(body.match(/<script(?![^>]* nonce=")/g)).toBeNull();
      expect(body).toContain(`data:image/png;base64,${PNG_BYTES.toString("base64")}`);
      expect(body).not.toContain("cdn.example.com");
      bodies.push(body.replace(/\/_m\/[A-Za-z0-9_-]{43}\//g, "/_m/T/").replaceAll(nonce!, "N"));
      // Its one use is spent; a tab opening it is refused.
      expect((await serveFrame(db(), store, frame.token, "app", frameRequest(frame.src))).status).toBe(404);
    }
    expect(bodies[0]).toBe(bodies[1]);
    expect(sha(await readText(store, v.entryHash))).toBe(before);

    const tab = await memberFrame(db(), reader, saved.pageId, { version: 1 });
    if (!tab.ok) throw new Error(tab.message);
    expect((await serveFrame(db(), store, tab.token, "app", new Request(tab.src, { headers: { "sec-fetch-dest": "document" } }))).status).toBe(404);
    expect((await serveFrame(db(), store, tab.token, "app", new Request(tab.src))).status).toBe(404);
  });

  it("serves a version its editor's page reported with its scripts off", async () => {
    const saved = await save({});
    if (!saved.ok) throw new Error(saved.message);
    const frame = await memberFrame(db(), owner, saved.pageId, { version: 1 });
    if (!frame.ok) throw new Error(frame.message);
    expect(await reportFrame(db(), frame.token, owner)).toBe(false); // not served yet: nothing to report
    await serveFrame(db(), store, frame.token, "app", frameRequest(frame.src));
    expect(await reportFrame(db(), frame.token, owner)).toBe(true);
    const again = await memberFrame(db(), reader, saved.pageId, { version: 1 });
    if (!again.ok) throw new Error(again.message);
    expect(again.mode).toBe("static");
    const res = await serveFrame(db(), store, again.token, "app", frameRequest(again.src));
    expect(res.headers.get("content-security-policy")).toContain("script-src 'none'");
    expect(await res.text()).not.toContain("<script");
  });

  it("a report from someone who only reads the page, with nobody named, or with another person's frame, is written down once and flags nothing", async () => {
    const saved = await save({});
    if (!saved.ok) throw new Error(saved.message);
    const served = async (as: Viewer) => {
      const frame = await memberFrame(db(), as, saved.pageId, { version: 1 });
      if (!frame.ok) throw new Error(frame.message);
      await serveFrame(db(), store, frame.token, "app", frameRequest(frame.src));
      return frame.token;
    };
    const mode = async () => {
      const f = await memberFrame(db(), owner, saved.pageId, { version: 1 });
      if (!f.ok) throw new Error(f.message);
      return f.mode;
    };
    const reports = () => db().select().from(audit).where(and(eq(audit.action, "artifact.frame_reported"), eq(audit.subjectId, saved.pageId)));
    // Someone who reads the page and cannot edit it.
    const theirs = await served(reader);
    expect(await reportFrame(db(), theirs, reader)).toBe(false);
    expect(await reportFrame(db(), await served(reader), reader)).toBe(false);
    // Nobody signed in (a page outside), and an editor handing in a token that was served to someone else.
    expect(await reportFrame(db(), await served(owner), null)).toBe(false);
    expect(await reportFrame(db(), await served(reader), owner)).toBe(false);
    expect(await mode()).toBe("scripts");
    // One row per version and reporter, however often it is reported.
    expect((await reports()).map((r) => [r.detail.reporter, r.actorId, r.detail.flagged]).sort()).toEqual([[owner.id, null, false], [reader.id, reader.id, false]].sort());
  });

  it("reports of one frame arriving at once are written down once", async () => {
    const saved = await save({});
    if (!saved.ok) throw new Error(saved.message);
    const frame = await memberFrame(db(), reader, saved.pageId, { version: 1 });
    if (!frame.ok) throw new Error(frame.message);
    await serveFrame(db(), store, frame.token, "app", frameRequest(frame.src));
    await Promise.all(Array.from({ length: 6 }, () => reportFrame(db(), frame.token, reader)));
    expect(await db().select().from(audit).where(and(eq(audit.action, "artifact.frame_reported"), eq(audit.subjectId, saved.pageId)))).toHaveLength(1);
  });

  it("previews an editor's draft, with the base version's files, and nobody else's", async () => {
    const saved = await save({ files: files() });
    if (!saved.ok) throw new Error(saved.message);
    const draft = await memberFrame(db(), owner, saved.pageId, { draft: '<img src="img/logo.png"><p>draft</p>', baseVersion: 1 });
    if (!draft.ok) throw new Error(draft.message);
    const body = await (await serveFrame(db(), store, draft.token, "app", frameRequest(draft.src))).text();
    expect(body).toContain("<p>draft</p>");
    expect(body).toContain("data:image/png;base64,");
    expect(await memberFrame(db(), reader, saved.pageId, { draft: "<p>x</p>", baseVersion: 1 })).toMatchObject({ ok: false, reason: "forbidden" });
  });
});

describe("an upload's bytes", () => {
  const zip = async (entries: Record<string, string | Buffer>) => {
    const z = new JSZip();
    for (const [name, data] of Object.entries(entries)) z.file(name, data);
    return z.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  };
  const limits = { maxBytes: 1024 * 1024, maxFiles: 10 };

  it("is one HTML file, or a zip with an index.html at its top or in its one folder", async () => {
    expect(await unpackArtifact(Buffer.from("<p>hi</p>"), limits)).toEqual({ html: "<p>hi</p>", files: [], whole: false });
    // A zip is the whole folder, less what a desktop or a checkout leaves in one.
    const flat = await unpackArtifact(await zip({ "index.html": "<p>z</p>", "img/a.png": PNG_BYTES, "__MACOSX/x": "junk", ".git/HEAD": "ref: refs/heads/main", "sub/.git/config": "x", ".DS_Store": "x" }), limits);
    expect(flat).toMatchObject({ html: "<p>z</p>", whole: true });
    expect("files" in flat && flat.files.map((f) => f.path)).toEqual(["img/a.png"]);
    const folder = await unpackArtifact(await zip({ "deck/index.html": "<p>d</p>", "deck/a.css": "a{}" }), limits);
    expect(folder).toMatchObject({ html: "<p>d</p>", files: [{ path: "a.css" }] });
  });

  it("refuses a zip with no index.html, a path that climbs out, too many files, or more than the limit once inflated", async () => {
    expect(await unpackArtifact(await zip({ "page.html": "<p/>" }), limits)).toMatchObject({ ok: false, reason: "invalid-artifact" });
    // A name that climbs out (written into the zip's headers as it is: zip tools tidy it away).
    const climbing = Buffer.from((await zip({ "index.html": "<p/>", "xx/evil.js": "x" })).toString("latin1").replaceAll("xx/evil.js", "../evil.js"), "latin1");
    expect(await unpackArtifact(climbing, limits)).toMatchObject({ ok: false, reason: "invalid-artifact" });
    const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}.css`, "a{}"]));
    expect(await unpackArtifact(await zip({ "index.html": "<p/>", ...many }), limits)).toMatchObject({ ok: false, reason: "too-large" });
    const bomb = await zip({ "index.html": "<p/>", "big.css": Buffer.alloc(2 * 1024 * 1024, 32) });
    expect(bomb.length).toBeLessThan(64 * 1024);
    expect(await unpackArtifact(bomb, limits)).toMatchObject({ ok: false, reason: "too-large" });
  });
});

