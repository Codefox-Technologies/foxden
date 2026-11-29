// Security review S5: an image dropped into a doc is referenced by the page itself, so it
// was outside purge, outside a move's "latest version only", and left in an export unscanned.
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { startExport } from "@/lib/export/export";
import { createPage } from "@/lib/pages/write";
import { chunks, PNG } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { moveToSpace } from "@/lib/write/move";
import { write } from "@/lib/write/test-fixtures";
import { purgeFileVersions } from "./purge";
import { readablePageImage } from "./read";
import { volumeStore } from "./store";
import { uploadDocImage } from "./upload";

const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-review-images-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function readAll(s: NodeJS.ReadableStream): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const c of s as AsyncIterable<Buffer>) parts.push(Buffer.from(c));
  return Buffer.concat(parts);
}

describe("images dropped into a doc", () => {
  it("are left behind by a move without history, can be purged, and stay out of the new space's export", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const author = await seedPerson(org);
    const newcomer = await seedPerson(org);
    const source = await seedSpace(org, { name: "Board", visibility: "private", members: [[author.id, "manage"]] });
    const destination = await seedSpace(org, { name: "Team", visibility: "private", members: [[author.id, "edit"], [newcomer.id, "manage"]] });

    // A screenshot of something confidential, pasted into a draft, then taken out again.
    const screenshot = Buffer.concat([PNG, randomBytes(16)]);
    const hash = createHash("sha256").update(screenshot).digest("hex");
    const { id: pageId } = await createPage(db(), author, { spaceId: source.id, title: "Plan" });
    const up = await uploadDocImage({ actor: { id: author.id, kind: "person" }, organisationId: org.id, pageId, body: chunks(screenshot) }, { store });
    if (!up.ok) throw new Error(up.message);
    await write({ organisationId: org.id, pageId, userId: author.id }, `Draft\n\n![board](${up.url})\n`);
    await write({ organisationId: org.id, pageId, userId: author.id }, "Clean version.\n");

    // Moved without its history: only "Clean version." should reach the new space's people.
    expect(await moveToSpace({ person: { ...author, kind: "person" }, pageId, spaceId: destination.id, withHistory: false })).toMatchObject({ ok: true });
    expect.soft(await readablePageImage(db(), newcomer, pageId, hash), "image from dropped history still served to the new space").toBeNull();

    // An admin cannot purge it: file purge refuses a doc page, and the doc purge does not touch blob_refs.
    expect.soft(await purgeFileVersions({ actorId: admin.id, organisationId: org.id, pageId, versions: [], reason: "leaked" })).not.toEqual({ ok: false, reason: "not-a-file" });

    // The new space's manager exports it, image bytes included.
    const started = await startExport({ viewer: newcomer, scope: { kind: "space", spaceId: destination.id } }, { store });
    if (!started.ok) throw new Error(started.message);
    const tar = gunzipSync(await readAll(started.stream)).toString("latin1");
    expect.soft(tar.includes(`blobs/${hash}`), "dropped-history image bytes in the export").toBe(false);
  });

  it("purge by hash: the doc stops serving it, and the answer names the other pages holding it that the manager can read", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const author = await seedPerson(org);
    const team = await seedSpace(org, { name: "Team", members: [[author.id, "edit"], [admin.id, "manage"]] });
    const hidden = await seedSpace(org, { name: "Mine", visibility: "private", members: [[author.id, "manage"]] });
    const screenshot = Buffer.concat([PNG, randomBytes(16)]);
    const hash = createHash("sha256").update(screenshot).digest("hex");
    const [one, two, three] = [await createPage(db(), author, { spaceId: team.id, title: "One" }), await createPage(db(), author, { spaceId: team.id, title: "Two" }), await createPage(db(), author, { spaceId: hidden.id, title: "Three" })];
    for (const p of [one, two, three]) {
      const up = await uploadDocImage({ actor: { id: author.id, kind: "person" }, organisationId: org.id, pageId: p.id, body: chunks(screenshot) }, { store });
      if (!up.ok) throw new Error(up.message);
      await write({ organisationId: org.id, pageId: p.id, userId: author.id }, `![shot](${up.url})\n`);
    }

    const purged = await purgeFileVersions({ actorId: admin.id, organisationId: org.id, pageId: one.id, versions: [], images: [hash], reason: "a key in a screenshot" });
    expect(purged).toMatchObject({ ok: true, versions: [], hashes: [hash], elsewhere: [{ pageId: two.id, versions: [] }] });
    expect(await readablePageImage(db(), admin, one.id, hash)).toBeNull();
    expect(await readablePageImage(db(), admin, two.id, hash)).not.toBeNull();
  });

  it("go into an export with their page, as a picture is never held for not being scanned (lib/files/types.ts)", async () => {
    const org = await seedOrg();
    const manager = await seedPerson(org);
    const space = await seedSpace(org, { name: "Board", members: [[manager.id, "manage"]] });
    const screenshot = Buffer.concat([PNG, randomBytes(16)]);
    const hash = createHash("sha256").update(screenshot).digest("hex");
    const { id: pageId } = await createPage(db(), manager, { spaceId: space.id, title: "Plan" });
    const up = await uploadDocImage({ actor: { id: manager.id, kind: "person" }, organisationId: org.id, pageId, body: chunks(screenshot) }, { store });
    if (!up.ok) throw new Error(up.message);
    await write({ organisationId: org.id, pageId, userId: manager.id }, `Plan\n\n![board](${up.url})\n`);

    const started = await startExport({ viewer: manager, scope: { kind: "space", spaceId: space.id } }, { store });
    if (!started.ok) throw new Error(started.message);
    const tar = gunzipSync(await readAll(started.stream)).toString("latin1");
    expect(tar.includes(`blobs/${hash}`)).toBe(true);
    expect(tar).not.toContain(`"image":"${hash}"`);
  });
});
