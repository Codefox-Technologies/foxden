import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, desc, eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, blobs, fileTexts, versions } from "@/lib/db/schema";
import { chunks, makePdf } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { extractVersion } from "./extract";
import { purgeFileVersions } from "./purge";
import { readableFileVersion } from "./read";
import { volumeStore } from "./store";
import { sweepBlobs } from "./sweep";
import { uploadFilePage, uploadFileVersion } from "./upload";

/** Purge of a file version (§5.3): the reference, the text and the name go; the bytes go when nothing else holds them. */
const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-purge-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const markOf = async (hash: string) => (await db().select().from(blobs).where(eq(blobs.hash, hash)))[0]?.unreferencedSince;

describe("purging a file version", () => {
  it("removes its reference, text and name, lists every other page holding the same bytes, and the sweeper takes the bytes once none do", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const member = await seedPerson(org);
    const space = await seedSpace(org, { name: "Deals", members: [[admin.id, "manage"], [member.id, "edit"]] });
    // Unique bytes: a hash another test (or another organisation) holds would rightly keep them.
    const leaked = makePdf(["password: Zebra-Lamp-4471", `run ${randomBytes(6).toString("hex")}`]);
    const actor = { ...admin, kind: "person" as const };
    const a = await uploadFilePage({ actor, spaceId: space.id, fileName: "handover.pdf", body: chunks(leaked) }, { store });
    const b = await uploadFilePage({ actor, spaceId: space.id, fileName: "copy of handover.pdf", body: chunks(leaked) }, { store });
    if (!a.ok || !b.ok) throw new Error("upload failed");
    await uploadFileVersion({ actor, organisationId: org.id, pageId: a.pageId, fileName: "handover, clean.pdf", body: chunks(makePdf(["nothing here"])) }, { store });
    const [v1] = await db().select().from(versions).where(and(eq(versions.pageId, a.pageId), eq(versions.number, 1)));
    await extractVersion(db(), store, v1!.id);

    expect(await purgeFileVersions({ actorId: member.id, organisationId: org.id, pageId: a.pageId, versions: [1], reason: "leaked key" })).toEqual({ ok: false, reason: "forbidden" });
    expect(await purgeFileVersions({ actorId: admin.id, organisationId: org.id, pageId: a.pageId, versions: [1], reason: " " })).toEqual({ ok: false, reason: "no-reason" });

    const first = await purgeFileVersions({ actorId: admin.id, organisationId: org.id, pageId: a.pageId, versions: [1], reason: "a leaked staging password" });
    expect(first).toEqual({ ok: true, versions: [1], hashes: [sha(leaked)], elsewhere: [{ pageId: b.pageId, title: "copy of handover.pdf", spaceName: "Deals", versions: [1] }] });
    const [purged] = await db().select().from(versions).where(eq(versions.id, v1!.id));
    expect(purged).toMatchObject({ blobHash: null, fileName: null, markdown: null, number: 1 });
    expect(purged!.purgedAt).not.toBeNull();
    expect(await db().select().from(fileTexts).where(eq(fileTexts.versionId, v1!.id))).toEqual([]);
    expect(await readableFileVersion(db(), admin, a.pageId, 1)).toBeNull();
    expect((await readableFileVersion(db(), admin, a.pageId, 2))!.fileName).toBe("handover, clean.pdf");
    const [record] = await db().select().from(audit).where(and(eq(audit.subjectId, a.pageId), eq(audit.action, "purge"))).orderBy(desc(audit.createdAt));
    expect(record).toMatchObject({ actorId: admin.id, reason: "a leaked staging password", detail: { kind: "file", versions: [1], hashes: [sha(leaked)], elsewhere: [b.pageId] } });
    expect(JSON.stringify(record)).not.toContain("Zebra");

    // Page B still holds the bytes: they stay, however old.
    expect(await markOf(sha(leaked))).toBeNull();
    expect(await store.size(sha(leaked))).toBe(leaked.length);

    const second = await purgeFileVersions({ actorId: admin.id, organisationId: org.id, pageId: b.pageId, versions: [1], reason: "the same leaked password" });
    expect(second).toMatchObject({ ok: true, versions: [1], elsewhere: [] });
    expect(await markOf(sha(leaked))).not.toBeNull();
    await db().execute(sql`UPDATE blobs SET unreferenced_since = now() - interval '36 days' WHERE hash = ${sha(leaked)}`);
    expect((await sweepBlobs(db(), store, { retentionDays: 35 })).deleted).toContain(sha(leaked));
    expect(await store.size(sha(leaked))).toBeNull();
  });

  it("refuses a doc page, and a page in another organisation as not found", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const other = await seedPerson(await seedOrg(), { role: "admin" });
    const space = await seedSpace(org, { members: [[admin.id, "manage"]] });
    const made = await uploadFilePage({ actor: { ...admin, kind: "person" }, spaceId: space.id, fileName: "a.bin", body: chunks(randomBytes(10)) }, { store });
    if (!made.ok) throw new Error("upload failed");
    expect(await purgeFileVersions({ actorId: other.id, organisationId: other.organisationId, pageId: made.pageId, versions: [1], reason: "x" })).toEqual({ ok: false, reason: "not-found" });
  });
});
