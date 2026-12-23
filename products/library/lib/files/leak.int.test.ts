import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, pages, spaceMembers } from "@/lib/db/schema";
import { trashPage } from "@/lib/pages/write";
import type { Viewer } from "@/lib/spaces/access";
import { chunks, makePdf, PNG } from "@/lib/test/pdf";
import { seedOrg, seedPage, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { fileVersions, readableFileVersion, readablePageImage } from "./read";
import { volumeStore } from "./store";
import { removeOldVersion } from "./purge";
import { mintDownload, mintUpload } from "./transfer";
import { uploadDocImage, uploadFilePage, uploadFileVersion } from "./upload";

/**
 * The permission rule for every way a file's bytes go out or come in. A member with no row in the private
 * space, its admin, another organisation's admin, and the owner against a trashed page are each refused
 * exactly as for a page that does not exist, without the title, and an upload is refused before a byte is
 * stored.
 */
const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-leak-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));
const SECRET = "Apex Rigging term sheet";

let owner: Viewer;
let outsiders: Array<[string, Viewer]>;
let secretSpace: { id: string };
let file: { pageId: string };
let doc: { id: string };
let imageHash: string;
let trashed: { pageId: string };
let trashedDoc: { id: string };

/** A body that records whether anything read it. */
function watched(bytes: Buffer) {
  const seen = { read: false };
  const body = (async function* () {
    seen.read = true;
    yield* chunks(bytes);
  })();
  return { body, seen };
}

beforeAll(async () => {
  const org = await seedOrg();
  owner = await seedPerson(org);
  const member = await seedPerson(org);
  const admin = await seedPerson(org, { role: "admin" });
  const foreign = await seedPerson(await seedOrg(), { role: "admin" });
  outsiders = [["a member without a row", member], ["the organisation's admin", admin], ["another organisation's admin", foreign]];
  secretSpace = await seedSpace(org, { name: `${SECRET} space`, visibility: "private", members: [[owner.id, "manage"]] });
  const actor = { ...owner, kind: "person" as const };
  const made = await uploadFilePage({ actor, spaceId: secretSpace.id, fileName: `${SECRET}.pdf`, body: chunks(makePdf([SECRET])) }, { store });
  const gone = await uploadFilePage({ actor, spaceId: secretSpace.id, fileName: `${SECRET}, old.pdf`, body: chunks(makePdf(["old"])) }, { store });
  if (!made.ok || !gone.ok) throw new Error("upload failed");
  file = made;
  trashed = gone;
  await trashPage(db(), owner, trashed.pageId);
  doc = await seedPage(org, secretSpace.id, { title: `${SECRET} notes`, authorId: owner.id });
  trashedDoc = await seedPage(org, secretSpace.id, { title: `${SECRET} old notes`, authorId: owner.id });
  const img = await uploadDocImage({ actor, organisationId: org.id, pageId: doc.id, body: chunks(PNG) }, { store });
  const img2 = await uploadDocImage({ actor, organisationId: org.id, pageId: trashedDoc.id, body: chunks(PNG) }, { store });
  if (!img.ok || !img2.ok) throw new Error("image upload failed");
  imageHash = img.hash;
  await trashPage(db(), owner, trashedDoc.id);
});

const leaks = (value: unknown) => JSON.stringify(value ?? null).includes(SECRET);

describe.each([0, 1, 2])("nothing of a file in a space they cannot read reaches %#", (i) => {
  const who = () => outsiders[i]![1];
  const actor = () => ({ id: who().id, kind: "person" as const });

  it("through a download, the version list or a doc's image", async () => {
    expect(await readableFileVersion(db(), who(), file.pageId, 1)).toBeNull();
    expect(await readableFileVersion(db(), who(), file.pageId, "latest")).toBeNull();
    expect(await fileVersions(db(), who(), file.pageId)).toBeNull();
    expect(await readablePageImage(db(), who(), doc.id, imageHash)).toBeNull();
  });

  it("through a transfer link", async () => {
    const base = { actor: actor(), organisationId: who().organisationId, pageId: file.pageId };
    for (const minted of [await mintDownload(db(), { ...base, version: 1 }), await mintUpload(db(), { ...base, baseVersion: 1, fileName: null })]) {
      expect(minted).toMatchObject({ ok: false, reason: "not-found" });
      expect(leaks(minted)).toBe(false);
    }
  });

  it("through every upload, refused before a byte is read", async () => {
    const attempts = [
      (body: AsyncIterable<Uint8Array>) => uploadFileVersion({ actor: actor(), organisationId: who().organisationId, pageId: file.pageId, fileName: "x.pdf", body }, { store }),
      (body: AsyncIterable<Uint8Array>) => uploadDocImage({ actor: actor(), organisationId: who().organisationId, pageId: doc.id, body }, { store }),
      (body: AsyncIterable<Uint8Array>) => uploadFilePage({ actor: { ...who(), kind: "person" }, spaceId: secretSpace.id, fileName: "x.pdf", body }, { store }),
    ];
    for (const attempt of attempts) {
      const { body, seen } = watched(PNG);
      const result = await attempt(body);
      expect(result).toMatchObject({ ok: false, reason: "not-found" });
      expect(leaks(result)).toBe(false);
      expect(seen.read).toBe(false);
    }
  });
});

describe("a trashed page", () => {
  it("serves none of its files or images, even to its owner", async () => {
    expect(await readableFileVersion(db(), owner, trashed.pageId, 1)).toBeNull();
    expect(await readablePageImage(db(), owner, trashedDoc.id, imageHash)).toBeNull();
    expect(await mintDownload(db(), { actor: { id: owner.id, kind: "person" }, organisationId: owner.organisationId, pageId: trashed.pageId, version: 1 })).toMatchObject({ reason: "not-found" });
    // The live doc beside it still shows the same image: the bytes are one, the pages are two.
    expect(await readablePageImage(db(), owner, doc.id, imageHash)).not.toBeNull();
  });

  it("takes no upload", async () => {
    const actor = { id: owner.id, kind: "person" as const };
    const { body, seen } = watched(randomBytes(10));
    expect(await uploadFileVersion({ actor, organisationId: owner.organisationId, pageId: trashed.pageId, fileName: "x", body }, { store })).toMatchObject({ reason: "not-found" });
    expect(await uploadDocImage({ actor, organisationId: owner.organisationId, pageId: trashedDoc.id, body: chunks(PNG) }, { store })).toMatchObject({ reason: "not-found" });
    expect(seen.read).toBe(false);
    const [row] = await db().select({ trashedAt: pages.trashedAt }).from(pages).where(eq(pages.id, trashed.pageId));
    expect(row!.trashedAt).not.toBeNull();
  });
});

it("a reader of the space may download but not upload", async () => {
  const org = { id: owner.organisationId, domain: "" };
  const reader = await seedPerson(org);
  await db().insert(spaceMembers).values({ organisationId: org.id, spaceId: secretSpace.id, userId: reader.id, spaceRight: "read" });
  expect(await readableFileVersion(db(), reader, file.pageId, 1)).not.toBeNull();
  const { body, seen } = watched(PNG);
  expect(await uploadFileVersion({ actor: { id: reader.id, kind: "person" }, organisationId: org.id, pageId: file.pageId, fileName: "x", body }, { store })).toMatchObject({ reason: "forbidden" });
  expect(seen.read).toBe(false);
});

describe("a manager removes an older version", () => {
  it("takes that version's file and its links, with a reason, and never the latest", async () => {
    const org = await seedOrg();
    const person = await seedPerson(org);
    const manager = await seedPerson(org, { role: "admin" });
    const space = await seedSpace(org, { name: "Files", visibility: "private", members: [[person.id, "manage"], [manager.id, "read"]] });
    const actor = { ...person, kind: "person" as const };
    const made = await uploadFilePage({ actor, spaceId: space.id, fileName: "terms.pdf", body: chunks(makePdf(["first"])) }, { store });
    if (!made.ok) throw new Error(made.message);
    const { pageId } = made;
    const twin = await uploadFilePage({ actor, spaceId: space.id, fileName: "twin.pdf", body: chunks(makePdf(["first"])) }, { store });
    if (!twin.ok) throw new Error(twin.message);
    await uploadFileVersion({ actor, organisationId: org.id, pageId, fileName: "terms.pdf", body: chunks(makePdf(["second"])) }, { store });
    const remove = (viewer: Viewer, version: number, reason = "It named a client.") => removeOldVersion(db(), viewer, { pageId, version, reason });

    // Refused, and none of it recorded as a removal: no manager, no reason, the latest, a version there is not.
    for (const [viewer, version, reason] of [[person, 1], [manager, 1, " "], [manager, 2], [manager, 9], [outsiders[2]![1], 1]] as Array<[Viewer, number, string?]>) {
      expect(await remove(viewer, version, reason)).toMatchObject({ ok: false });
    }
    const removals = () => db().select().from(audit).where(and(eq(audit.subjectId, pageId), eq(audit.action, "purge")));
    expect(await removals()).toHaveLength(0);
    expect(await readableFileVersion(db(), person, pageId, 1)).not.toBeNull();

    expect(await remove(manager, 1)).toMatchObject({ ok: true, elsewhere: [{ pageId: twin.pageId, versions: [1] }] });
    expect(await readableFileVersion(db(), person, pageId, 1)).toBeNull();
    expect(await readableFileVersion(db(), person, pageId, 2)).not.toBeNull();
    expect((await fileVersions(db(), person, pageId))!.map((v) => [v.number, v.purgedAt !== null])).toEqual([[2, false], [1, true]]);
    expect(await removals()).toMatchObject([{ actorId: manager.id, reason: "It named a client." }]);
    expect(await remove(manager, 1)).toMatchObject({ ok: false });
    expect(await removals()).toHaveLength(1);
  });
});
