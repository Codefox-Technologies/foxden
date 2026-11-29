import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { blobRefs, blobs, jobOutbox, pages, versions } from "@/lib/db/schema";
import { chunks, makePdf, PNG } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { holdBlob, referenceFromPage, storeBlob } from "./blobs";
import { EXTRACT_JOB } from "./jobs";
import { fileVersions, readableFileVersion, readablePageImage } from "./read";
import { volumeStore, type BlobStore } from "./store";
import { sweepBlobs } from "./sweep";
import { uploadDocImage, uploadFilePage, uploadFileVersion } from "./upload";

const db = () => getDb();
const roots: string[] = [];
function freshStore(): BlobStore & { root: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), "library-files-"));
  roots.push(root);
  return Object.assign(volumeStore(root), { root });
}
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const RETENTION = 35;
/** Moves a blob's mark back past the retention period, as if it had been unreferenced that long. */
const age = (hash: string) => db().execute(sql`UPDATE blobs SET unreferenced_since = now() - make_interval(days => ${RETENTION + 1}) WHERE hash = ${hash}`);
const blobRow = async (hash: string) => (await db().select().from(blobs).where(eq(blobs.hash, hash)))[0] ?? null;
const filesIn = (store: { root: string }) => {
  const base = path.join(store.root, "blobs");
  try {
    return readdirSync(base).flatMap((fan) => readdirSync(path.join(base, fan)));
  } catch {
    return [];
  }
};

async function editor() {
  const org = await seedOrg();
  const person = await seedPerson(org, { role: "admin" });
  const space = await seedSpace(org, { members: [[person.id, "manage"]] });
  return { org, person, space, actor: { ...person, kind: "person" as const } };
}

describe("file pages and their versions", () => {
  it("uploads a file as a new page, and a new copy as its next version", async () => {
    const store = freshStore();
    const { person, space, actor } = await editor();
    const first = makePdf(["The proposal, first cut"]);
    const made = await uploadFilePage({ actor, spaceId: space.id, fileName: "../../Apex proposal.pdf", body: chunks(first) }, { store });
    expect(made).toMatchObject({ ok: true, version: 1, hash: sha(first), size: first.length, contentType: "application/pdf" });
    if (!made.ok) return;
    const [page] = await db().select().from(pages).where(eq(pages.id, made.pageId));
    expect(page).toMatchObject({ kind: "file", title: "Apex proposal.pdf", spaceId: space.id });

    const second = makePdf(["The proposal, second cut"]);
    const next = await uploadFileVersion({ actor, organisationId: person.organisationId, pageId: made.pageId, fileName: "Apex proposal v2.pdf", body: chunks(second), baseVersion: 1 }, { store });
    expect(next).toMatchObject({ ok: true, version: 2 });

    const listed = await fileVersions(db(), person, made.pageId);
    expect(listed!.map((v) => [v.number, v.fileName, v.size, v.scan.status, v.credentialFlagged])).toEqual([
      [2, "Apex proposal v2.pdf", second.length, "pending", true],
      [1, "Apex proposal.pdf", first.length, "pending", true],
    ]);
    expect((await readableFileVersion(db(), person, made.pageId, "latest"))!.version).toBe(2);
    // Each version holds its bytes by reference, and each is queued for extraction once.
    const refs = await db().select().from(blobRefs).innerJoin(versions, eq(versions.id, blobRefs.versionId)).where(eq(versions.pageId, made.pageId));
    expect(refs.map((r) => r.blob_refs.hash).sort()).toEqual([sha(first), sha(second)].sort());
    const jobs = await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, EXTRACT_JOB), sql`${jobOutbox.payload}->>'pageId' = ${made.pageId}`));
    expect(jobs).toHaveLength(2);
  });

  it("refuses a stale base, and an upload onto a doc", async () => {
    const store = freshStore();
    const { person, space, actor } = await editor();
    const made = await uploadFilePage({ actor, spaceId: space.id, fileName: "a.txt", body: chunks(Buffer.from("one")) }, { store });
    if (!made.ok) throw new Error("upload failed");
    await uploadFileVersion({ actor, organisationId: person.organisationId, pageId: made.pageId, fileName: "a.txt", body: chunks(Buffer.from("two")) }, { store });
    const stale = await uploadFileVersion({ actor, organisationId: person.organisationId, pageId: made.pageId, fileName: "a.txt", body: chunks(Buffer.from("three")), baseVersion: 1 }, { store });
    expect(stale).toMatchObject({ ok: false, reason: "stale-base", currentVersion: 2 });
    const doc = await uploadDocImage({ actor, organisationId: person.organisationId, pageId: made.pageId, body: chunks(PNG) }, { store });
    expect(doc).toMatchObject({ ok: false, reason: "not-a-doc" });
  });

  it("refuses a file over the operator's limit before it is kept", async () => {
    const store = freshStore();
    const { space, actor } = await editor();
    const big = await uploadFilePage({ actor, spaceId: space.id, fileName: "big.bin", body: chunks(randomBytes(4096)) }, { store, maxBytes: 1024 });
    expect(big).toMatchObject({ ok: false, reason: "too-large" });
    expect(filesIn(store)).toEqual([]);
  });

  it("stores concurrent identical uploads once: one blob, one copy of the bytes, a reference each", async () => {
    const store = freshStore();
    const { person, space, actor } = await editor();
    const bytes = randomBytes(200_000);
    const results = await Promise.all([1, 2, 3].map((i) => uploadFilePage({ actor, spaceId: space.id, fileName: `copy ${i}.bin`, body: chunks(bytes, 10_000) }, { store })));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(filesIn(store)).toEqual([sha(bytes)]);
    expect(await db().select().from(blobs).where(eq(blobs.hash, sha(bytes)))).toHaveLength(1);
    expect(await db().select().from(blobRefs).where(and(eq(blobRefs.hash, sha(bytes)), eq(blobRefs.organisationId, person.organisationId)))).toHaveLength(3);
    expect((await blobRow(sha(bytes)))!.unreferencedSince).toBeNull();
  });
});

describe("bytes before references, and the sweeper (§15.3)", () => {
  it("a crash after the bytes are stored and before the referrer commits leaves an unreferenced blob, which the sweeper removes after the retention period", async () => {
    const store = freshStore();
    const bytes = randomBytes(5000);
    const blob = await storeBlob(db(), store, chunks(bytes), { maxBytes: 1e6 });
    // ...and the process dies here: nothing refers to it.
    expect((await blobRow(blob.hash))!.unreferencedSince).not.toBeNull();
    expect(await store.size(blob.hash)).toBe(5000);

    expect((await sweepBlobs(db(), store, { retentionDays: RETENTION })).deleted).not.toContain(blob.hash);
    expect(await store.size(blob.hash)).toBe(5000);
    await age(blob.hash);
    expect((await sweepBlobs(db(), store, { retentionDays: RETENTION })).deleted).toContain(blob.hash);
    expect(await store.size(blob.hash)).toBeNull();
    expect(await blobRow(blob.hash)).toBeNull();
  });

  it("a crash before the bytes are placed leaves no reference and nothing in the store; the row it leaves is swept", async () => {
    const real = freshStore();
    const dying: BlobStore = {
      ...real,
      async stage(body, opts) {
        const staged = await real.stage(body, opts);
        return { ...staged, place: async () => { throw new Error("killed mid-placement"); } };
      },
    };
    const { space, actor } = await editor();
    const bytes = randomBytes(3000);
    await expect(uploadFilePage({ actor, spaceId: space.id, fileName: "x.bin", body: chunks(bytes) }, { store: dying })).rejects.toThrow(/killed/);
    expect(await db().select().from(versions).where(eq(versions.blobHash, sha(bytes)))).toEqual([]);
    expect(await db().select().from(blobRefs).where(eq(blobRefs.hash, sha(bytes)))).toEqual([]);
    expect(filesIn(real)).toEqual([]);
    expect(readdirSync(path.join(real.root, "staging"))).toEqual([]);
    await age(sha(bytes));
    expect((await sweepBlobs(db(), real, { retentionDays: RETENTION })).deleted).toContain(sha(bytes));
  });

  it("never writes a reference to bytes that are not in the store", async () => {
    const store = freshStore();
    const { person, space, actor } = await editor();
    const made = await uploadFilePage({ actor, spaceId: space.id, fileName: "a.bin", body: chunks(randomBytes(100)) }, { store });
    if (!made.ok) throw new Error("upload failed");
    const blob = await storeBlob(db(), store, chunks(Buffer.from("will vanish")), { maxBytes: 1e6 });
    await store.delete(blob.hash); // lost from under its row
    await expect(
      db().transaction(async (tx) => {
        await holdBlob(tx, store, blob);
        await referenceFromPage(tx, { organisationId: person.organisationId, pageId: made.pageId, hash: blob.hash });
      }),
    ).rejects.toThrow(/not in the store/);
    expect(await db().select().from(blobRefs).where(eq(blobRefs.hash, blob.hash))).toEqual([]);
  });

  it("never deletes a blob that gains a reference during its pass", async () => {
    const store = freshStore();
    const { person, space, actor } = await editor();
    const made = await uploadFilePage({ actor, spaceId: space.id, fileName: "a.bin", body: chunks(randomBytes(100)) }, { store });
    if (!made.ok) throw new Error("upload failed");
    const blob = await storeBlob(db(), store, chunks(randomBytes(4000)), { maxBytes: 1e6 });
    await age(blob.hash);

    // A referrer holds the blob and is writing its reference, uncommitted, when the sweeper reaches it.
    let commit!: () => void;
    const held = new Promise<void>((r) => (commit = r));
    let holding!: () => void;
    const isHolding = new Promise<void>((r) => (holding = r));
    const referrer = db().transaction(async (tx) => {
      await holdBlob(tx, store, blob);
      await referenceFromPage(tx, { organisationId: person.organisationId, pageId: made.pageId, hash: blob.hash });
      holding();
      await held;
    });
    await isHolding;
    const sweep = sweepBlobs(db(), store, { retentionDays: RETENTION });
    await new Promise((r) => setTimeout(r, 300)); // the sweeper is waiting on the row lock
    commit();
    await referrer;
    const swept = await sweep;
    expect(swept.deleted).not.toContain(blob.hash);
    expect(await store.size(blob.hash)).toBe(4000);
    expect((await blobRow(blob.hash))!.unreferencedSince).toBeNull();
  });

  it("lets two referrers of the same bytes, open at once, both commit: the second waits for the first", async () => {
    const store = freshStore();
    const { org, space, actor } = await editor();
    const pagesMade = [];
    for (const name of ["a.bin", "b.bin"]) {
      const made = await uploadFilePage({ actor, spaceId: space.id, fileName: name, body: chunks(randomBytes(50)) }, { store });
      if (!made.ok) throw new Error("upload failed");
      pagesMade.push(made.pageId);
    }
    // Unreferenced, so each reference's trigger updates the blob's row: two referrers that both held
    // it before either wrote would wait on each other for ever (the database would kill one).
    const blob = await storeBlob(db(), store, chunks(randomBytes(3000)), { maxBytes: 1e6 });
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    let firstHolds!: () => void;
    const holding = new Promise<void>((r) => (firstHolds = r));
    const refer = (pageId: string, onHeld: () => void) =>
      db().transaction(async (tx) => {
        await holdBlob(tx, store, blob);
        onHeld();
        await gate;
        await referenceFromPage(tx, { organisationId: org.id, pageId, hash: blob.hash });
      });
    const first = refer(pagesMade[0]!, firstHolds);
    await holding;
    const second = refer(pagesMade[1]!, () => {});
    await new Promise((r) => setTimeout(r, 200));
    go();
    await Promise.all([first, second]);
    expect(await db().select().from(blobRefs).where(eq(blobRefs.hash, blob.hash))).toHaveLength(2);
  });

  it("an old unreferenced blob uploaded again is fresh again, and kept", async () => {
    const store = freshStore();
    const bytes = randomBytes(2000);
    const blob = await storeBlob(db(), store, chunks(bytes), { maxBytes: 1e6 });
    await age(blob.hash);
    await storeBlob(db(), store, chunks(bytes), { maxBytes: 1e6 });
    expect((await sweepBlobs(db(), store, { retentionDays: RETENTION })).deleted).not.toContain(blob.hash);
    expect(await store.size(blob.hash)).toBe(2000);
  });
});

describe("images in docs (§5.4)", () => {
  it("stores a dropped image once, referenced by the doc page, and serves it to the page's readers", async () => {
    const store = freshStore();
    const { org, person, space, actor } = await editor();
    const [doc] = await db()
      .insert(pages)
      .values({ id: `pge_${randomBytes(8).toString("hex")}`, organisationId: org.id, spaceId: space.id, sortKey: "a0", kind: "doc", title: "Notes" })
      .returning();
    const up = await uploadDocImage({ actor, organisationId: org.id, pageId: doc!.id, body: chunks(PNG) }, { store });
    expect(up).toMatchObject({ ok: true, url: `/api/pages/${doc!.id}/images/${sha(PNG)}`, contentType: "image/png" });
    const again = await uploadDocImage({ actor, organisationId: org.id, pageId: doc!.id, body: chunks(PNG) }, { store });
    expect(again.ok).toBe(true);
    expect(await db().select().from(blobRefs).where(eq(blobRefs.pageId, doc!.id))).toHaveLength(1);
    expect(await readablePageImage(db(), person, doc!.id, sha(PNG))).toMatchObject({ hash: sha(PNG), contentType: "image/png" });

    const notAnImage = await uploadDocImage({ actor, organisationId: org.id, pageId: doc!.id, body: chunks(Buffer.from("<svg onload=alert(1)>")) }, { store });
    expect(notAnImage).toMatchObject({ ok: false, reason: "not-an-image" });
    expect(await db().select().from(blobRefs).where(eq(blobRefs.pageId, doc!.id))).toHaveLength(1);
  });
});
