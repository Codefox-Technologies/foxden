import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { spaceMembers } from "@/lib/db/schema";
import { volumeStore } from "@/lib/files/store";
import { compareVersions } from "@/lib/history/compare";
import type { Viewer } from "@/lib/spaces/access";
import { PNG_BYTES, seedArtifact } from "@/lib/test/artifacts";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { memberFrame } from "./frames";
import { serveMedia } from "./media";
import { artifactVersion } from "./read";
import { serveFrame } from "./serve";
import { saveArtifact } from "./write";

/**
 * The permission rule (§7.5, §17) for an artifact: a person who cannot read its page gets no frame, no
 * media, no source and no comparison, each answered as for a page that does not exist; and a reader who
 * loses the page after its frame was drawn loses the frame and its media at once.
 */
const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-artifact-leak-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));
const SECRET = "Apex Rigging term sheet";
const BIG = Buffer.concat([PNG_BYTES, Buffer.alloc(300 * 1024, 7)]);

let owner: Viewer;
let reader: Viewer;
let outsiders: Array<[string, Viewer]>;
let pageId: string;
let mediaHash: string;
let spaceId: string;

const iframe = (src: string) => new Request(src, { headers: { "sec-fetch-dest": "iframe" } });
const image = (url: string) => new Request(new URL(url, "http://localhost:3000"), { headers: { "sec-fetch-dest": "image" } });

beforeAll(async () => {
  const org = await seedOrg();
  owner = await seedPerson(org);
  reader = await seedPerson(org);
  const member = await seedPerson(org);
  const admin = await seedPerson(org, { role: "admin" });
  const foreign = await seedPerson(await seedOrg(), { role: "admin" });
  outsiders = [["a member without a row", member], ["the organisation's admin", admin], ["another organisation's admin", foreign]];
  const space = await seedSpace(org, { name: `${SECRET} space`, visibility: "private", members: [[owner.id, "manage"], [reader.id, "read"]] });
  spaceId = space.id;
  const saved = await seedArtifact(owner, space.id, { title: SECRET, html: `<h1>${SECRET}</h1><img src="big.png">`, files: [{ path: "big.png", bytes: BIG }] }, { store });
  pageId = saved.pageId;
  await saveArtifact({ actor: { id: owner.id, kind: "person" }, viewer: owner, target: { pageId, baseVersion: 1 }, html: `<h1>${SECRET}, v2</h1><img src="big.png">`, channel: "editor" }, { store });
  mediaHash = (await artifactVersion(db(), { organisationId: org.id, pageId }, 1))!.assets[0]!.hash;
});

describe("an artifact, to someone who cannot read its page", () => {
  it("has no frame, no draft preview and no comparison", async () => {
    for (const [who, v] of outsiders) {
      expect(await memberFrame(db(), v, pageId, { version: 1 }), who).toMatchObject({ ok: false, reason: "not-found" });
      expect(await memberFrame(db(), v, pageId, { draft: "<p>x</p>", baseVersion: 1 }), who).toMatchObject({ ok: false, reason: "not-found" });
      expect(await compareVersions(db(), v, pageId, 1, 2, store), who).toBeNull();
    }
  });

  it("cannot be written to, and is answered as missing, never as forbidden", async () => {
    for (const [who, v] of outsiders) {
      const r = await saveArtifact({ actor: { id: v.id, kind: "person" }, viewer: v, target: { pageId, baseVersion: 2 }, html: "<p>x</p>", channel: "editor" }, { store });
      expect(r, who).toMatchObject({ ok: false, reason: "not-found" });
      expect(JSON.stringify(r)).not.toContain(SECRET);
    }
  });

  it("is shown to its reader, compared as source, and taken away with the page", async () => {
    const cmp = await compareVersions(db(), reader, pageId, 1, 2, store);
    expect(cmp?.kind).toBe("source");
    expect(cmp && "lines" in cmp && cmp.lines.diff).toContain(`+<h1>${SECRET}, v2</h1>`);

    const frame = await memberFrame(db(), reader, pageId, { version: 1 });
    if (!frame.ok) throw new Error(frame.message);
    const served = await serveFrame(db(), store, frame.token, "app", iframe(frame.src));
    const media = /\/_m\/[A-Za-z0-9_-]{43}\/[0-9a-f]{64}/.exec(await served.text())?.[0];
    expect(media).toBe(`${media!.slice(0, -64)}${mediaHash}`);
    const [token, hash] = media!.split("/").slice(2);
    expect((await serveMedia(db(), store, token!, hash!, "app", image(media!))).status).toBe(200);

    const next = await memberFrame(db(), reader, pageId, { version: 2 });
    if (!next.ok) throw new Error(next.message);
    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, reader.id)));
    expect((await serveFrame(db(), store, next.token, "app", iframe(next.src))).status).toBe(404);
    expect((await serveMedia(db(), store, token!, hash!, "app", image(media!))).status).toBe(404);
    expect(await memberFrame(db(), reader, pageId, { version: 1 })).toMatchObject({ ok: false, reason: "not-found" });
  });
});
