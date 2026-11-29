/**
 * New from template (design §7.2, docs/templates.md): a template and its pages copied in order from their
 * latest versions, files sharing their bytes and counted under the target space's quota, artifacts with
 * their files, links between the template's pages leading to the copies, and the two refusals made
 * before anything is written: a flagged template, and one past the page limit.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { artifactAssets, artifactMeta, blobRefs, blobs, links, pages, spaceMembers } from "@/lib/db/schema";
import { QUOTA_LOCK, setSpaceQuota, spaceUsage } from "@/lib/files/quota";
import { readablePageImage } from "@/lib/files/read";
import { volumeStore } from "@/lib/files/store";
import { uploadDocImage, uploadFilePage } from "@/lib/files/upload";
import { PNG_BYTES, seedArtifact } from "@/lib/test/artifacts";
import { chunks, PNG } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { write } from "@/lib/write/test-fixtures";
import { copyTemplate } from "./copy";
import { setTemplateScope } from "./mark";
import { copiedTree, doc, scannedClean } from "./test-fixtures";

const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-templates-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const live = (spaceId: string, title: string) => db().select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, spaceId), eq(pages.title, title), isNull(pages.trashedAt)));

async function world() {
  const org = await seedOrg();
  const author = await seedPerson(org, { name: "Ada Author" });
  const copier = await seedPerson(org, { name: "Cy Copier" });
  const team = await seedSpace(org, { name: "Team", visibility: "org", members: [[author.id, "manage"], [copier.id, "edit"]] });
  const client = await seedSpace(org, { name: "Client", visibility: "private", members: [[copier.id, "manage"]] });
  return { org, author, copier, team, client };
}

describe("new from template", () => {
  it("copies the template and its pages in order, each a first version noted where it came from, with links between them leading to the copies", async () => {
    const { org, author, copier, team } = await world();
    const outside = await doc(author, team.id, "Price book", "# Price book\n");
    const folder = await doc(author, team.id, "Client folder", "", { folder: true });
    const plan = await doc(author, team.id, "Plan", `---\nowner: [[Notes]]\n---\n\n# Plan\n\nSee [[Notes]], [[Notes|the notes]] and [the folder](/p/${folder}). Prices: [[Price book]].\n`, { parentId: folder });
    const notes = await doc(author, team.id, "Notes", "First notes.\n", { parentId: folder });
    await write({ organisationId: org.id, pageId: notes, userId: author.id }, "# Notes\n\nWhat we heard. Back to [[Client folder]].\n");
    await doc(author, team.id, "Minutes", "Minutes.\n", { parentId: plan });
    await setTemplateScope(db(), author, folder, "space");

    const copied = await copyTemplate(copier, { templateId: folder, spaceId: team.id, title: "Acme" }, { store });
    if (!copied.ok) throw new Error(copied.message);
    expect(copied.pages).toBe(4);

    const tree = await copiedTree(copied.pageId);
    expect(tree.map((p) => [p.title, p.kind, p.madeAsFolder])).toEqual([
      ["Acme", "doc", true],
      ["Plan", "doc", false],
      ["Minutes", "doc", false],
      ["Notes", "doc", false],
    ]);
    const [acme, planCopy, minutesCopy, notesCopy] = tree;
    expect(planCopy!.parentId).toBe(acme!.id);
    expect(minutesCopy!.parentId).toBe(planCopy!.id);
    expect(notesCopy!.parentId).toBe(acme!.id);
    // A copy is an ordinary page, made by the person who copied it, one version each.
    for (const p of tree) {
      expect(p.templateScope).toBeNull();
      expect(p.versions).toHaveLength(1);
      expect(p.versions[0]).toMatchObject({ number: 1, authorIds: [copier.id], channel: "editor" });
    }
    expect(tree.map((p) => p.versions[0]!.note)).toEqual(["From Client folder, version 1", "From Client folder / Plan, version 2", "From Client folder / Plan / Minutes, version 2", "From Client folder / Notes, version 3"]);

    // Links to the template's pages lead to the copies; a link elsewhere is left as written.
    const planText = planCopy!.versions[0]!.markdown!;
    expect(planText).toBe(`---\nowner: [Notes](/p/${notesCopy!.id})\n---\n\n# Plan\n\nSee [Notes](/p/${notesCopy!.id}), [the notes](/p/${notesCopy!.id}) and [the folder](/p/${acme!.id}). Prices: [[Price book]].\n`);
    expect(notesCopy!.versions[0]!.markdown).toBe(`# Notes\n\nWhat we heard. Back to [Client folder](/p/${acme!.id}).\n`);
    const planLinks = await db().select({ to: links.toPageId, type: links.linkType }).from(links).where(eq(links.fromPageId, planCopy!.id)).orderBy(links.ordinal);
    expect(planLinks).toEqual([
      { to: notesCopy!.id, type: "owner" },
      { to: notesCopy!.id, type: null },
      { to: notesCopy!.id, type: null },
      { to: acme!.id, type: null },
      { to: outside, type: null },
    ]);
    // The template is untouched.
    expect((await copiedTree(folder)).map((p) => p.id)).toEqual([folder, plan, expect.any(String), notes]);
  });

  it("copies a file by its bytes, counted once more under the target space's quota, and an image a doc shows with it", async () => {
    const { org, author, copier, team, client } = await world();
    const bytes = randomBytes(300 * 1024);
    const hash = createHash("sha256").update(bytes).digest("hex");
    const folder = await doc(author, team.id, "Kit", "", { folder: true });
    const file = await uploadFilePage({ actor: { ...author, kind: "person" }, spaceId: team.id, parentId: folder, fileName: "terms.pdf", body: chunks(bytes) }, { store });
    if (!file.ok) throw new Error(file.message);
    await scannedClean(file.pageId);
    const shot = Buffer.concat([PNG, randomBytes(32)]);
    const shotHash = createHash("sha256").update(shot).digest("hex");
    const withImage = await doc(author, team.id, "Cover", "", { parentId: folder });
    const up = await uploadDocImage({ actor: { id: author.id, kind: "person" }, organisationId: org.id, pageId: withImage, body: chunks(shot) }, { store });
    if (!up.ok) throw new Error(up.message);
    await write({ organisationId: org.id, pageId: withImage, userId: author.id }, `![logo](${up.url})\n`);
    await setTemplateScope(db(), author, folder, "space");

    // A space's own template is offered in that space only; the organisation's reach the client space.
    expect(await copyTemplate(copier, { templateId: folder, spaceId: client.id }, { store })).toMatchObject({ ok: false, reason: "not-offered" });
    const admin = await seedPerson(org, { role: "admin" });
    await db().insert(spaceMembers).values({ organisationId: org.id, spaceId: team.id, userId: admin.id, spaceRight: "edit" });
    await setTemplateScope(db(), admin, folder, "organisation");

    const blobsBefore = (await db().select({ n: count() }).from(blobs))[0]!.n;
    const usedBefore = await spaceUsage(db(), client.id);
    const copied = await copyTemplate(copier, { templateId: folder, spaceId: client.id }, { store });
    if (!copied.ok) throw new Error(copied.message);
    const [kit, terms, cover] = await copiedTree(copied.pageId);
    expect([kit!.title, terms!.title, cover!.title]).toEqual(["Kit", "terms.pdf", "Cover"]);
    expect(terms!.versions[0]).toMatchObject({ blobHash: hash, fileName: "terms.pdf", channel: "editor", authorIds: [copier.id] });
    // The same bytes, stored once for the install, now held by the client space as well.
    expect((await db().select({ n: count() }).from(blobs))[0]!.n).toBe(blobsBefore);
    expect(await spaceUsage(db(), client.id)).toBe(usedBefore + bytes.length + shot.length);
    // The image is shown through the copy, which holds it: the client space's people see it there.
    expect(cover!.versions[0]!.markdown).toBe(`![logo](/api/pages/${cover!.id}/images/${shotHash})\n`);
    expect(await readablePageImage(db(), copier, cover!.id, shotHash)).toMatchObject({ hash: shotHash });

    // A space whose quota the file would pass is refused it, and nothing half-copied is left in its tree.
    const tight = await seedSpace(org, { name: "Tight", visibility: "private", members: [[copier.id, "manage"], [admin.id, "read"]] });
    await setSpaceQuota(db(), admin, tight.id, 1);
    const filler = await uploadFilePage({ actor: { ...copier, kind: "person" }, spaceId: tight.id, fileName: "filler.bin", body: chunks(randomBytes(800 * 1024)) }, { store });
    if (!filler.ok) throw new Error(filler.message);
    const refused = await copyTemplate(copier, { templateId: folder, spaceId: tight.id }, { store });
    expect(refused).toMatchObject({ ok: false, reason: "over-quota" });
    expect(await live(tight.id, "Kit")).toEqual([]);
    expect(await live(tight.id, "terms.pdf")).toEqual([]);
  });

  it("takes the space's quota lock before the row lock on a file's bytes, as an upload does, so a copy and an upload of the same bytes at once never deadlock", async () => {
    const { org, author, copier, team } = await world();
    const bytes = randomBytes(1024);
    const folder = await doc(author, team.id, "Kit", "", { folder: true });
    const file = await uploadFilePage({ actor: { ...author, kind: "person" }, spaceId: team.id, parentId: folder, fileName: "terms.pdf", body: chunks(bytes) }, { store });
    if (!file.ok) throw new Error(file.message);
    await scannedClean(file.pageId);
    await setTemplateScope(db(), author, folder, "space");
    await setSpaceQuota(db(), await seedPerson(org, { role: "admin" }), team.id, 1);
    let copied: Promise<unknown> = Promise.resolve();
    // An upload of the same bytes meanwhile: the quota lock first, then the bytes' row (`holdBlob`).
    await db().transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${QUOTA_LOCK}, hashtext(${team.id}))`);
      copied = copyTemplate(copier, { templateId: folder, spaceId: team.id, title: "Kit for Acme" }, { store }).then((r) => r, (e: unknown) => e);
      for (let tries = 0; ; tries++) {
        const [waiting] = (await db().execute(sql`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)) as unknown as Array<{ n: number }>;
        if (waiting!.n > 0) break;
        if (tries > 400) throw new Error("The copy never waited for the quota lock.");
        await new Promise((r) => setTimeout(r, 25));
      }
      await tx.execute(sql`SELECT size FROM blobs WHERE hash = ${createHash("sha256").update(bytes).digest("hex")} FOR NO KEY UPDATE`);
    });
    expect(await copied).toMatchObject({ ok: true });
  });

  it("copies an artifact with its files and what its save read from it", async () => {
    const { author, copier, team } = await world();
    const saved = await seedArtifact(author, team.id, { title: "Pitch", html: '<!doctype html><section data-section="intro"><h1>Intro</h1><img src="logo.png"></section>', files: [{ path: "logo.png", bytes: PNG_BYTES }] }, { store });
    await setTemplateScope(db(), author, saved.pageId, "space");

    const copied = await copyTemplate(copier, { templateId: saved.pageId, spaceId: team.id, title: "Pitch for Acme" }, { store });
    if (!copied.ok) throw new Error(copied.message);
    const [pitch] = await copiedTree(copied.pageId);
    const [source] = (await copiedTree(saved.pageId))[0]!.versions.slice(-1);
    const version = pitch!.versions[0]!;
    expect(pitch).toMatchObject({ title: "Pitch for Acme", kind: "artifact" });
    expect(version).toMatchObject({ blobHash: source!.blobHash, credentialFlagged: false, channel: "editor" });
    const assetsOf = (versionId: string) => db().select({ path: artifactAssets.path, hash: artifactAssets.blobHash, size: artifactAssets.size }).from(artifactAssets).where(eq(artifactAssets.versionId, versionId));
    expect(await assetsOf(version.id)).toEqual(await assetsOf(source!.id));
    expect(await assetsOf(version.id)).toHaveLength(1);
    const [meta] = await db().select({ sections: artifactMeta.sections }).from(artifactMeta).where(eq(artifactMeta.versionId, version.id));
    expect(meta!.sections).toEqual([{ id: "intro", title: "Intro" }]);
    // The version refers to its HTML and its file, so neither is swept while the copy holds them.
    const refs = await db().select({ hash: blobRefs.hash }).from(blobRefs).where(eq(blobRefs.versionId, version.id));
    expect(refs.map((r) => r.hash).sort()).toEqual([source!.blobHash!, (await assetsOf(source!.id))[0]!.hash].sort());
  });

  it("refuses a template holding a flagged version, with the reason, before anything is written", async () => {
    const { author, copier, team } = await world();
    const folder = await doc(author, team.id, "Onboarding", "", { folder: true });
    await doc(author, team.id, "Accounts", "The deploy token: ghp_Z8m3Qx7Lp2Rk9Vt4Wn6Bj1Ch5Df0Gs3Ea8Yu\n", { parentId: folder });
    await setTemplateScope(db(), author, folder, "space");
    const refused = await copyTemplate(copier, { templateId: folder, spaceId: team.id, title: "New starter" }, { store });
    expect(refused).toMatchObject({ ok: false, reason: "flagged" });
    expect((refused as { message: string }).message).toMatch(/^Accounts holds something shaped like a credential/);
    expect(await live(team.id, "New starter")).toEqual([]);
  });

  it("refuses a template with more pages than one copy takes, before anything is written", async () => {
    const { author, copier, team } = await world();
    const folder = await doc(author, team.id, "Big", "", { folder: true });
    for (const t of ["One", "Two", "Three"]) await doc(author, team.id, t, `${t}.\n`, { parentId: folder });
    await setTemplateScope(db(), author, folder, "space");
    expect(await copyTemplate(copier, { templateId: folder, spaceId: team.id, title: "Big copy" }, { store, maxPages: 3 })).toMatchObject({
      ok: false,
      reason: "too-many",
      message: "Big holds more than 3 pages, and one copy takes at most 3. Copy a smaller part of it.",
    });
    expect(await live(team.id, "Big copy")).toEqual([]);
    const copied = await copyTemplate(copier, { templateId: folder, spaceId: team.id, title: "Big copy" }, { store, maxPages: 4 });
    expect(copied).toMatchObject({ ok: true, pages: 4 });
    // Its pages inside, not the template's other copies, and nothing in the trash.
    const made = await copiedTree((copied as { pageId: string }).pageId);
    expect(await db().select({ id: pages.id }).from(pages).where(and(inArray(pages.id, made.map((p) => p.id)), isNull(pages.trashedAt)))).toHaveLength(4);
  });
});
