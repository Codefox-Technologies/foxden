import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { blobRefs, blobs, pages } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { chunks } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { holdBlob, referenceFromPage } from "./blobs";
import { purgeFileVersions } from "./purge";
import { volumeStore } from "./store";
import { sweepBlobs } from "./sweep";
import { uploadFilePage } from "./upload";

/**
 * Durability review D4 and D9 (fixed by 0013): §15.3 rule 2, "clean-up waits on continuous disuse". The `blob_refs` trigger
 * (0001) can leave `unreferenced_since` set on a blob that is still referenced (the race its comment
 * admits), and nothing ever clears or refreshes that stale mark: the DELETE branch only writes the
 * mark `WHERE unreferenced_since IS NULL`, and the sweeper leaves a referenced blob's mark alone. So
 * when the real last reference goes, possibly months later, the blob is already "unreferenced since"
 * the race, and the next sweep deletes its bytes at once rather than after the retention period.
 * Anything that still names the bytes from before that moment (the updater's rollback snapshot, a
 * restore of the DB alone) then refers to bytes that are gone.
 */
const db = () => getDb();
const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mark = async (hash: string) => (await db().select({ at: blobs.unreferencedSince }).from(blobs).where(eq(blobs.hash, hash)))[0]?.at ?? null;
const refs = async (hash: string) => (await db().select().from(blobRefs).where(eq(blobRefs.hash, hash))).length;

async function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), "library-review-blobs-"));
  roots.push(root);
  const store = volumeStore(root);
  const org = await seedOrg();
  const admin = await seedPerson(org, { role: "admin" });
  const space = await seedSpace(org, { members: [[admin.id, "manage"]] });
  const actor = { ...admin, kind: "person" as const };
  const doc = newId("pge");
  await db().insert(pages).values({ id: doc, organisationId: org.id, spaceId: space.id, sortKey: "z0", kind: "doc", title: "A doc" });
  return { store, org, admin, space, actor, doc };
}

describe("the blob mark under concurrent add and drop", () => {
  it("keeps a blob's bytes for the retention period after its last reference goes, even when a reference was added while another was dropped", async () => {
    const { store, org, admin, space, actor, doc } = await setup();
    const bytes = randomBytes(4000);
    const made = await uploadFilePage({ actor, spaceId: space.id, fileName: "shared.bin", body: chunks(bytes) }, { db: db(), store });
    if (!made.ok) throw new Error(made.message);
    const hash = made.hash;
    expect(await mark(hash)).toBeNull();

    // T_add: the same bytes referenced by a doc (an image dropped in), mid-transaction.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let added!: () => void;
    const holding = new Promise<void>((r) => (added = r));
    const tAdd = db().transaction(async (tx) => {
      await holdBlob(tx, store, { hash, size: bytes.length });
      await referenceFromPage(tx, { organisationId: org.id, pageId: doc, hash });
      added();
      await gate;
    });
    await holding;
    // T_drop: the file version's own reference purged meanwhile (any drop of the other reference does).
    const tDrop = purgeFileVersions({ actorId: admin.id, organisationId: org.id, pageId: made.pageId, versions: [1], reason: "review" }, db());
    await sleep(300); // T_drop's trigger is now waiting on T_add's row lock
    release();
    await tAdd;
    expect((await tDrop).ok).toBe(true);

    // The doc's reference stands. Before 0013 the blob was marked unreferenced all the same (the stale mark).
    expect(await refs(hash)).toBe(1);
    const staleMark = await mark(hash);

    // Forty days of the doc holding the image: whatever mark there is, is forty days old.
    await db().execute(sql`UPDATE blobs SET unreferenced_since = now() - interval '40 days' WHERE hash = ${hash} AND unreferenced_since IS NOT NULL`);
    const kept = await sweepBlobs(db(), store, { retentionDays: 35 });
    expect(kept.deleted).not.toContain(hash); // the re-check under the lock sees the reference
    expect(await store.size(hash)).toBe(bytes.length);

    // Now the doc's reference, its last, goes (a purge, a trash removal, a move: anything).
    await db().delete(blobRefs).where(eq(blobRefs.pageId, doc));
    expect(await refs(hash)).toBe(0);

    // Rule 2: the bytes stay for the retention period from now. Before 0013 the trigger did not refresh a
    // mark that was already set, so the next sweep deleted bytes referenced a moment ago.
    const swept = await sweepBlobs(db(), store, { retentionDays: 35 });
    expect(swept.deleted.includes(hash), `swept at once (marked while still referenced: ${staleMark?.toISOString() ?? "no"})`).toBe(false);
    expect(await store.size(hash)).toBe(bytes.length);
  });

  it("marks a blob unreferenced when its last two references are dropped at once", async () => {
    const { store, org, admin, space, actor } = await setup();
    const bytes = randomBytes(3000);
    const one = await uploadFilePage({ actor, spaceId: space.id, fileName: "one.bin", body: chunks(bytes) }, { db: db(), store });
    const two = await uploadFilePage({ actor, spaceId: space.id, fileName: "two.bin", body: chunks(bytes) }, { db: db(), store });
    if (!one.ok || !two.ok) throw new Error("upload failed");
    expect(one.hash).toBe(two.hash);
    const hash = one.hash;

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let dropped!: () => void;
    const holding = new Promise<void>((r) => (dropped = r));
    // Page one's purge, exactly as purgeFileVersions does it, held open after its delete.
    const first = db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL library.purge = 'on'`);
      await tx.execute(sql`DELETE FROM blob_refs WHERE version_id = (SELECT id FROM versions WHERE page_id = ${one.pageId})`);
      await tx.execute(sql`UPDATE versions SET blob_hash = NULL, file_name = NULL, purged_at = now(), credential_flagged = false WHERE page_id = ${one.pageId}`);
      dropped();
      await gate;
    });
    await holding;
    const second = purgeFileVersions({ actorId: admin.id, organisationId: org.id, pageId: two.pageId, versions: [1], reason: "review" }, db());
    await sleep(200);
    release();
    await first;
    expect((await second).ok).toBe(true);

    expect(await refs(hash)).toBe(0);
    const [{ n }] = (await db().execute(sql`SELECT count(*)::int AS n FROM versions WHERE blob_hash = ${hash}`)) as unknown as Array<{ n: number }>;
    expect(n).toBe(0);
    // Unreferenced, so it must be marked. Before 0013 both triggers saw the other's reference, nothing
    // marked it, and no sweep would ever take the bytes (a leak, not a loss).
    expect(await mark(hash), "an unreferenced blob with no mark is never swept").not.toBeNull();
  });

  it("clears a mark it finds on a referenced blob, so the retention period counts from the last reference", async () => {
    const { store, space, actor } = await setup();
    const bytes = randomBytes(2000);
    const made = await uploadFilePage({ actor, spaceId: space.id, fileName: "kept.bin", body: chunks(bytes) }, { db: db(), store });
    if (!made.ok) throw new Error(made.message);
    // A mark left by the old trigger's race, long past the retention period, on a blob still referenced.
    await db().execute(sql`UPDATE blobs SET unreferenced_since = now() - interval '40 days' WHERE hash = ${made.hash}`);
    expect((await sweepBlobs(db(), store, { retentionDays: 35 })).deleted).not.toContain(made.hash);
    expect(await mark(made.hash)).toBeNull();
  });
});
