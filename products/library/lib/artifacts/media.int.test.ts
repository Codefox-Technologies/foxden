import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { volumeStore } from "@/lib/files/store";
import type { Viewer } from "@/lib/spaces/access";
import { seedArtifact } from "@/lib/test/artifacts";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { mintFrameToken, mintMediaToken, useFrameToken, type FrameGrant } from "./frame-token";
import { serveMedia } from "./media";
import { artifactVersion } from "./read";

/**
 * An artifact's streamed media (design §10): only a hash its version holds, for an audience that may still
 * read it, in byte ranges, with no cookie set; everything else is the same 404.
 */
const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-media-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const VIDEO = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));
const VIDEO_HASH = createHash("sha256").update(VIDEO).digest("hex");
const HTML = `<!doctype html><video src="media/intro.mp4" controls></video>`;

let owner: Viewer;
let spaceId: string;
let grant: FrameGrant;
let token: string;
let foreignHash: string;
let theirHash: string;

const get = (t: string, hash: string, headers: Record<string, string> = {}) =>
  serveMedia(db(), store, t, hash, "app", new Request(`http://localhost:3000/_m/${t}/${hash}`, { headers: { "sec-fetch-dest": "video", ...headers } }));

beforeAll(async () => {
  const org = await seedOrg();
  owner = await seedPerson(org);
  const space = await seedSpace(org, { members: [[owner.id, "manage"]] });
  spaceId = space.id;
  const saved = await seedArtifact(owner, space.id, { html: HTML, files: [{ path: "media/intro.mp4", bytes: VIDEO }] }, { store });
  const v = (await artifactVersion(db(), { organisationId: org.id, pageId: saved.pageId }, saved.version))!;
  const minted = await mintFrameToken(db(), { organisationId: org.id, pageId: saved.pageId, versionId: v.id, audience: { kind: "member", userId: owner.id }, base: "app", mode: "scripts" }, 60_000);
  grant = (await useFrameToken(db(), minted.token, "app"))!;
  token = await mintMediaToken(db(), grant, 60 * 60_000);

  // The same organisation's other artifact, and another organisation's, each with media of its own.
  const other = await seedArtifact(owner, space.id, { html: '<img src="a.png">', files: [{ path: "a.png", bytes: Buffer.from("other-bytes") }] }, { store });
  const otherV = (await artifactVersion(db(), { organisationId: org.id, pageId: other.pageId }, 1))!;
  foreignHash = otherV.assets[0]!.hash;
  const org2 = await seedOrg();
  const them = await seedPerson(org2);
  const theirs = await seedArtifact(them, (await seedSpace(org2, { members: [[them.id, "manage"]] })).id, { html: HTML, files: [{ path: "media/intro.mp4", bytes: Buffer.from("theirs") }] }, { store });
  theirHash = (await artifactVersion(db(), { organisationId: org2.id, pageId: theirs.pageId }, 1))!.assets[0]!.hash;
});

describe("an artifact's media", () => {
  it("serves a hash its version holds, whole, with no cookie set", async () => {
    const res = await get(token, VIDEO_HASH);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(Buffer.from(await res.arrayBuffer()).equals(VIDEO)).toBe(true);
  });

  it("honours byte ranges: 206 for one it can send, 416 for one it cannot", async () => {
    const part = await get(token, VIDEO_HASH, { range: "bytes=100-199" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 100-199/${VIDEO.length}`);
    expect(Buffer.from(await part.arrayBuffer()).equals(VIDEO.subarray(100, 200))).toBe(true);
    const tail = await get(token, VIDEO_HASH, { range: "bytes=-10" });
    expect(tail.status).toBe(206);
    expect((await tail.arrayBuffer()).byteLength).toBe(10);
    const past = await get(token, VIDEO_HASH, { range: "bytes=99999-" });
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe(`bytes */${VIDEO.length}`);
  });

  it("answers 404 for another version's hash, another organisation's, a wrong hash or an expired token", async () => {
    expect((await get(token, foreignHash)).status).toBe(404);
    expect((await get(token, theirHash)).status).toBe(404);
    expect((await get(token, "0".repeat(64))).status).toBe(404);
    expect((await get(token, "not-a-hash")).status).toBe(404);
    const expired = await mintMediaToken(db(), grant, 60_000, new Date(Date.now() - 2 * 60_000));
    expect((await get(expired, VIDEO_HASH)).status).toBe(404);
    expect((await get("x".repeat(43), VIDEO_HASH)).status).toBe(404);
    // The rooms' route does not take a member's token.
    const rooms = await serveMedia(db(), store, token, VIDEO_HASH, "rooms", new Request("http://localhost:3000/", { headers: { "sec-fetch-dest": "video" } }));
    expect(rooms.status).toBe(404);
  });

  it("serves only what a page shows by address: a kept script, font or file of another kind has none", async () => {
    const saved = await seedArtifact(
      owner,
      spaceId,
      { html: '<img src="a.png"><script src="app.js"></script>', files: [{ path: "a.png", bytes: Buffer.from("picture") }, { path: "app.js", bytes: Buffer.from("1;") }, { path: "a.woff2", bytes: Buffer.from("font") }, { path: "notes.txt", bytes: Buffer.from("notes") }, { path: "copy.txt", bytes: Buffer.from("picture") }] },
      { store },
    );
    const v = (await artifactVersion(db(), { organisationId: grant.organisationId, pageId: saved.pageId }, 1))!;
    const minted = await mintFrameToken(db(), { organisationId: grant.organisationId, pageId: saved.pageId, versionId: v.id, audience: { kind: "member", userId: owner.id }, base: "app", mode: "scripts" }, 60_000);
    const media = await mintMediaToken(db(), (await useFrameToken(db(), minted.token, "app"))!, 60 * 60_000);
    const hashOf = (p: string) => v.assets.find((a) => a.path === p)!.hash;
    for (const p of ["app.js", "a.woff2", "notes.txt"]) expect((await get(media, hashOf(p), { "sec-fetch-dest": "image" })).status, p).toBe(404);
    // The picture is served, though a file of another kind holds the same bytes.
    expect(hashOf("copy.txt")).toBe(hashOf("a.png"));
    const picture = await get(media, hashOf("a.png"), { "sec-fetch-dest": "image" });
    expect(picture.status).toBe(200);
    expect(picture.headers.get("content-type")).toBe("image/png");
  });

  it("is never a page: a document or a frame asking is refused", async () => {
    expect((await get(token, VIDEO_HASH, { "sec-fetch-dest": "document" })).status).toBe(404);
    expect((await get(token, VIDEO_HASH, { "sec-fetch-dest": "iframe" })).status).toBe(404);
    expect((await get(token, VIDEO_HASH, { "sec-fetch-dest": "image" })).status).toBe(200);
  });
});
