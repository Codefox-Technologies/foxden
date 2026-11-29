import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { spaceMembers } from "@/lib/db/schema";
import { volumeStore } from "@/lib/files/store";
import type { Viewer } from "@/lib/spaces/access";
import { PNG_BYTES, seedArtifact } from "@/lib/test/artifacts";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { trashPage } from "@/lib/pages/write";
import { frameFolder } from "./csp";
import { folderPath, serveFolderFile } from "./folder";
import { FOLDER_GRANT_MS, folderGrant, keepFolderOpen } from "./frame-token";
import { memberFrame } from "./frames";
import { serveMedia } from "./media";
import { serveFrame } from "./serve";

/**
 * A frame's own files, by name (design §10): once a frame has been served as its folder's page, the version's
 * pictures, video and audio answer at their paths under the frame's token, to an audience that may still read the
 * page, for a while after their last use; everything else is the same 404, and nothing is ever a redirect.
 */
const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-folder-"));
// The routes read the store from the environment: the same folder as the one seeded here.
process.env.LIBRARY_FILES_DIR = root;
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const VIDEO = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>parent.postMessage("ran","*")</script><rect width="4" height="4"/></svg>');
// Named in script alone, as an app names its pictures: nothing in the HTML or a stylesheet says where they are.
const HTML = '<!doctype html><html data-frame="window"><body><script src="app.js"></script></body></html>';
const FILES = [
  { path: "app.js", bytes: Buffer.from('document.body.appendChild(new Image()).src = "media/" + "studio" + ".png";') },
  { path: "media/studio.png", bytes: PNG_BYTES },
  { path: "media/intro film.mp4", bytes: VIDEO },
  { path: "media/words.vtt", bytes: Buffer.from("WEBVTT\n") },
  { path: "media/mark.svg", bytes: SVG },
  { path: "fonts/a.woff2", bytes: Buffer.from("font") },
  { path: "css/late.css", bytes: Buffer.from("body{}") },
  { path: "data/tour.json", bytes: Buffer.from("{}") },
];

let owner: Viewer;
let reader: Viewer;
let spaceId: string;
let pageId: string;
let otherPageId: string;
let namedPageId: string;

/** A frame for `who`, served as its folder's page (or at the older address), and its token. */
async function served(who: Viewer, page = pageId, inFolder = true, now = new Date()) {
  const frame = await memberFrame(db(), who, page, { version: 1 });
  if (!frame.ok) throw new Error(frame.message);
  const res = await serveFrame(db(), store, frame.token, "app", new Request(frame.src, { headers: { "sec-fetch-dest": "iframe" } }), now, inFolder);
  expect(res.status).toBe(200);
  return { token: frame.token, src: frame.src, res };
}
const get = (token: string, file: string, headers: Record<string, string> = {}, now = new Date(), base: "app" | "rooms" = "app") =>
  serveFolderFile(db(), store, token, file.split("/"), base, new Request(`http://localhost:3000/_f/${token}/${file}`, { headers: { "sec-fetch-dest": "image", ...headers } }), now);

beforeAll(async () => {
  const org = await seedOrg();
  owner = await seedPerson(org);
  reader = await seedPerson(org);
  const space = await seedSpace(org, { visibility: "private", members: [[owner.id, "manage"], [reader.id, "read"]] });
  spaceId = space.id;
  pageId = (await seedArtifact(owner, space.id, { html: HTML, files: FILES }, { store })).pageId;
  otherPageId = (await seedArtifact(owner, space.id, { html: "<p>another</p>", files: [{ path: "media/secret.png", bytes: Buffer.concat([PNG_BYTES, Buffer.from("other")]) }] }, { store })).pageId;
  // A picture its HTML names, large enough to be streamed by hash and not written into the page.
  namedPageId = (await seedArtifact(owner, space.id, { html: '<img src="big.png">', files: [{ path: "big.png", bytes: Buffer.concat([PNG_BYTES, Buffer.alloc(300 * 1024, 7)]) }] }, { store })).pageId;
});

describe("a path under a frame's token", () => {
  it("names a picture, video or audio file by a clean path from the folder's root, and nothing else", () => {
    expect(folderPath(["media", "studio.png"])).toBe("media/studio.png");
    expect(folderPath(["media", "intro film.mp4"])).toBe("media/intro film.mp4");
    expect(folderPath(["a.mp3"])).toBe("a.mp3");
    // Captions among what has no address: a sealed frame is another origin to them, and no browser loads them so.
    for (const bad of [["a.vtt"], [], ["index.html"], ["app.js"], ["css", "late.css"], ["fonts", "a.woff2"], ["data", "tour.json"], ["media"], ["media", ""], ["..", "x.png"], ["media", "..", "x.png"], ["media", ".", "x.png"], [".", "x.png"], ["media/x.png"], ["media", "a/b.png"], ["media\\x.png"], ["", "x.png"], ["media", "x.png\0.png"], ["me\0dia", "x.png"]]) {
      expect(folderPath(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("a frame's own files, by name", () => {
  it("is served as its folder's page, with that folder in its policy for pictures and media alone", async () => {
    const f = await served(reader);
    expect(f.src).toMatch(/\/_f\/[A-Za-z0-9_-]{43}\/index\.html$/);
    const folder = frameFolder({ app: new URL(f.src).origin, rooms: new URL(f.src).origin }, "app", f.token);
    const policy = f.res.headers.get("content-security-policy")!.split(", ")[0]!;
    expect(policy).toContain(`img-src data: blob: ${new URL(f.src).origin}/_m/ ${folder};`);
    expect(policy).toContain(`media-src ${new URL(f.src).origin}/_m/ ${folder} blob:;`);
    // Nothing else may come from there: no script, no stylesheet, no font, no fetch, no frame.
    for (const directive of policy.split("; ").filter((d) => !/^(img|media)-src /.test(d))) expect(directive, directive).not.toContain(folder);
    // The script the page names is written into it, never fetched; the picture it names in script is not in the page at all.
    const body = await f.res.text();
    expect(body).toContain('"media/" + "studio" + ".png"');
    expect(body).not.toContain("/_m/");
  });

  it("answers the version's pictures, video and audio at their paths, as media", async () => {
    const { token } = await served(reader);
    const png = await get(token, "media/studio.png");
    expect(png.status).toBe(200);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await png.arrayBuffer()).equals(PNG_BYTES)).toBe(true);
    expect(png.headers.get("set-cookie")).toBeNull();
    expect(png.headers.get("cache-control")).toBe("private, no-store");
    expect(png.headers.get("x-content-type-options")).toBe("nosniff");
    expect(png.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(png.headers.get("cross-origin-resource-policy")).toBe("cross-origin");

    const part = await get(token, "media/intro film.mp4", { "sec-fetch-dest": "video", range: "bytes=100-199" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 100-199/${VIDEO.length}`);
    expect(Buffer.from(await part.arrayBuffer()).equals(VIDEO.subarray(100, 200))).toBe(true);
    // A browser that says nothing of what it asks for (an older Safari) is answered too.
    expect((await serveFolderFile(db(), store, token, ["media", "studio.png"], "app", new Request("http://localhost:3000/"))).status).toBe(200);
    // Asked for its size alone, and for a part it does not have.
    const head = await serveFolderFile(db(), store, token, ["media", "intro film.mp4"], "app", new Request("http://localhost:3000/", { method: "HEAD", headers: { "sec-fetch-dest": "video" } }));
    expect([head.status, head.headers.get("content-length"), head.body]).toEqual([200, String(VIDEO.length), null]);
    const past = await get(token, "media/intro film.mp4", { "sec-fetch-dest": "video", range: `bytes=${VIDEO.length + 10}-` });
    expect([past.status, past.headers.get("content-range")]).toEqual([416, `bytes */${VIDEO.length}`]);
  });

  it("has no address for anything else the folder keeps, or for a path it does not hold", async () => {
    const { token } = await served(reader);
    for (const file of ["app.js", "fonts/a.woff2", "css/late.css", "data/tour.json", "media/words.vtt", "index.html", "media/missing.png", "media/../media/studio.png", "MEDIA/studio.png"]) {
      const res = await get(token, file);
      expect(res.status, file).toBe(404);
      expect(res.headers.get("location"), file).toBeNull();
    }
    // Another page's files are not in this folder, and this frame's token opens no other.
    expect((await get(token, "media/secret.png")).status).toBe(404);
    const other = await served(reader, otherPageId);
    expect((await get(other.token, "media/secret.png")).status).toBe(200);
    expect((await get(other.token, "media/studio.png")).status).toBe(404);
  });

  it("is never a page: asked for as a document or a frame it is refused, and an SVG is only ever a picture", async () => {
    const { token } = await served(reader);
    for (const dest of ["document", "iframe", "frame", "script", "style", "font", "empty", "worker", "object", "embed"]) expect((await get(token, "media/mark.svg", { "sec-fetch-dest": dest })).status, dest).toBe(404);
    const svg = await get(token, "media/mark.svg");
    expect(svg.status).toBe(200);
    expect(svg.headers.get("content-type")).toBe("image/svg+xml");
    expect(svg.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  });

  it("is open only once the frame has been served as its folder's page, and only on its own origin's route", async () => {
    const minted = await memberFrame(db(), reader, pageId, { version: 1 });
    if (!minted.ok) throw new Error(minted.message);
    expect((await get(minted.token, "media/studio.png")).status).toBe(404);
    // Served at the older address, the token alone, a frame has no folder.
    const old = await served(reader, pageId, false);
    expect(old.res.headers.get("content-security-policy")).not.toContain(`/_f/${old.token}/`);
    expect((await get(old.token, "media/studio.png")).status).toBe(404);
    const { token } = await served(reader);
    expect((await get(token, "media/studio.png", {}, new Date(), "rooms")).status).toBe(404);
    expect((await get("x".repeat(43), "media/studio.png")).status).toBe(404);
    expect((await get("not a token", "media/studio.png")).status).toBe(404);
    // The frame's token is no media token, and its media token opens no folder.
    const media = /\/_m\/([A-Za-z0-9_-]{43})\/([0-9a-f]{64})/.exec(await (await served(reader, namedPageId)).res.text())!;
    const named = await served(reader, namedPageId);
    const asImage = (t: string) => serveMedia(db(), store, t, media[2]!, "app", new Request("http://localhost:3000/", { headers: { "sec-fetch-dest": "image" } }));
    expect((await asImage(media[1]!)).status).toBe(200);
    expect((await asImage(named.token)).status).toBe(404);
    expect((await get(media[1]!, "big.png")).status).toBe(404);
    expect((await get(named.token, "big.png")).status).toBe(200);
  });

  it("stays open for a while after a file was last served from it, and shuts when left alone", async () => {
    const start = new Date();
    const after = (ms: number) => new Date(start.getTime() + ms);
    const alone = await served(reader, pageId, true, start);
    expect((await get(alone.token, "media/studio.png", {}, after(FOLDER_GRANT_MS + 1000))).status).toBe(404);
    // Used, it is renewed from each use: four uses, each most of an hour after the last.
    const used = await served(reader, pageId, true, start);
    let at = 0;
    for (let i = 0; i < 4; i++) {
      at += FOLDER_GRANT_MS - 60_000;
      expect((await get(used.token, "media/studio.png", {}, after(at))).status, `after ${at} ms`).toBe(200);
    }
    // Asking in vain renews nothing: not for a file it does not hold, nor for one that is no picture.
    const vain = await served(reader, pageId, true, start);
    for (const file of ["media/missing.png", "app.js"]) expect((await get(vain.token, file, {}, after(FOLDER_GRANT_MS - 60_000))).status).toBe(404);
    expect((await get(vain.token, "media/studio.png", {}, after(FOLDER_GRANT_MS + 1000))).status).toBe(404);
  });

  it("is never open past the life of the frame's media, however it is used", async () => {
    const { token } = await served(reader);
    const first = (await folderGrant(db(), token, "app"))!;
    const life = 90 * 60_000;
    const at = (minutes: number) => new Date(first.served.getTime() + minutes * 60_000);
    // Used at 59 minutes, it would stay open until 119: it stops at 90, the media's own end.
    await keepFolderOpen(db(), token, first, life, at(59));
    const renewed = (await folderGrant(db(), token, "app", at(59)))!;
    expect(renewed.until.getTime()).toBe(at(90).getTime());
    expect(await folderGrant(db(), token, "app", at(89))).not.toBeNull();
    // And using it again there moves nothing.
    await keepFolderOpen(db(), token, renewed, life, at(89));
    expect((await folderGrant(db(), token, "app", at(89)))!.until.getTime()).toBe(at(90).getTime());
    expect(await folderGrant(db(), token, "app", at(91))).toBeNull();
  });

  it("gives a draft its base version's folder, and a draft with no version none", async () => {
    const draft = await memberFrame(db(), owner, pageId, { draft: "<h1>Draft</h1><script>1</script>", baseVersion: 1 });
    if (!draft.ok) throw new Error(draft.message);
    const res = await serveFrame(db(), store, draft.token, "app", new Request(draft.src, { headers: { "sec-fetch-dest": "iframe" } }), new Date(), true);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Draft");
    expect((await get(draft.token, "media/studio.png")).status).toBe(200);
    const bare = await memberFrame(db(), owner, pageId, { draft: "<h1>Draft</h1>", baseVersion: null });
    if (!bare.ok) throw new Error(bare.message);
    const none = await serveFrame(db(), store, bare.token, "app", new Request(bare.src, { headers: { "sec-fetch-dest": "iframe" } }), new Date(), true);
    expect(none.status).toBe(200);
    expect(none.headers.get("content-security-policy")).not.toContain(`/_f/${bare.token}/`);
    expect((await get(bare.token, "media/studio.png")).status).toBe(404);
  });

  it("is reached through the route as the router hands a path over, a segment at a time", async () => {
    const { GET } = await import("@/app/%5Ff/[token]/[...path]/route");
    const outside = await import("@/app/(outside)/r/%5Ff/[token]/[...path]/route");
    const frame = await memberFrame(db(), reader, pageId, { version: 1 });
    if (!frame.ok) throw new Error(frame.message);
    const ask = (route: typeof GET, segments: string[], dest: string) => route(new Request(`http://localhost:3000/_f/${frame.token}/${segments.join("/")}`, { headers: { "sec-fetch-dest": dest } }), { params: Promise.resolve({ token: frame.token, path: segments }) });
    // Before the page, nothing; the page once; then its pictures, and nothing else, and not on the rooms' route.
    expect((await ask(GET, ["media", "studio.png"], "image")).status).toBe(404);
    const page = await ask(GET, ["index.html"], "iframe");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain(`/_f/${frame.token}/;`);
    expect((await ask(GET, ["index.html"], "iframe")).status).toBe(404);
    const picture = await ask(GET, ["media", "studio.png"], "image");
    expect(picture.status).toBe(200);
    expect(Buffer.from(await picture.arrayBuffer()).equals(PNG_BYTES)).toBe(true);
    expect((await ask(GET, ["media", "intro film.mp4"], "video")).status).toBe(200);
    expect((await ask(GET, ["media%2Fstudio.png"], "image")).status).toBe(404);
    expect((await ask(GET, ["media/studio.png"], "image")).status).toBe(404);
    expect((await ask(GET, ["index.html", "x"], "iframe")).status).toBe(404);
    expect((await ask(GET, ["app.js"], "script")).status).toBe(404);
    expect((await ask(outside.GET, ["media", "studio.png"], "image")).status).toBe(404);
    expect((await ask(outside.GET, ["index.html"], "iframe")).status).toBe(404);
  });

  it("is taken away with the page: from a reader who loses it, and from everyone when it goes to the trash", async () => {
    const { token } = await served(reader);
    const mine = await served(owner);
    expect((await get(token, "media/studio.png")).status).toBe(200);
    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, reader.id)));
    expect((await get(token, "media/studio.png")).status).toBe(404);
    expect((await get(mine.token, "media/studio.png")).status).toBe(200);
    await trashPage(db(), owner, pageId);
    expect((await get(mine.token, "media/studio.png")).status).toBe(404);
  });
});
