import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, blobRefs, blobs, docState, docUpdates, favourites, fileTexts, links, pages, pageSearch, pageVisits, transferLinks, versions } from "@/lib/db/schema";
import { extractVersion } from "@/lib/files/extract";
import { volumeStore } from "@/lib/files/store";
import { mintDownload } from "@/lib/files/transfer";
import { uploadDocImage, uploadFilePage } from "@/lib/files/upload";
import { recordVisit, setFavourite } from "@/lib/pages/personal";
import { createPage, restorePage, trashPage } from "@/lib/pages/write";
import { chunks, makePdf, PNG } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { type, write } from "./test-fixtures";
import { endSession, openSession } from "./session";
import { removeExpiredTrash } from "./trash";

/** The trash's final removal (§7.1): after 30 days a trashed page goes for good, with everything that is its own. */

const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-trash-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Backdates when these pages went to the trash, all to one instant, as a trash of a page and its children is. */
const trashedDaysAgo = (ids: string[], days: number) =>
  db().execute(sql`UPDATE pages SET trashed_at = now() - make_interval(days => ${days}) WHERE id IN ${sql`(${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`}`);

describe("the trash's final removal", () => {
  it("deletes only pages trashed more than 30 days ago, with their versions, log, links, index and files", async () => {
    const org = await seedOrg();
    const person = await seedPerson(org);
    const actor = { ...person, kind: "person" as const };
    const space = await seedSpace(org, { members: [[person.id, "manage"]] });
    const save = async (pageId: string, markdown: string) => {
      const r = await write({ organisationId: org.id, pageId, userId: person.id }, markdown);
      if (!r.ok) throw new Error(r.message);
    };
    const page = async (title: string, markdown: string, parentId?: string) => {
      const { id } = await createPage(db(), person, { spaceId: space.id, title, parentId });
      await save(id, markdown);
      return id;
    };

    const live = await page("Live", "Links to [[Old plan]].\n");
    const old = await page("Old plan", "See [[Live]].\n");
    const oldChild = await page("Old detail", "Detail.\n", old);
    await openSession(db(), old);
    await type({ organisationId: org.id, pageId: old }, "See [[Live]], typed.\n", person.id);
    await endSession(db(), old, { authorIds: [person.id] });
    expect(await uploadDocImage({ actor, organisationId: org.id, pageId: old, body: chunks(PNG) }, { store })).toMatchObject({ ok: true });
    await recordVisit(db(), person, old);
    await setFavourite(db(), person, old, true);
    const pdf = makePdf([`Old contract ${randomBytes(6).toString("hex")}`]);
    const file = await uploadFilePage({ actor, spaceId: space.id, fileName: "contract.pdf", body: chunks(pdf) }, { store });
    if (!file.ok) throw new Error("upload failed");
    const [fileVersion] = await db().select().from(versions).where(eq(versions.pageId, file.pageId));
    await extractVersion(db(), store, fileVersion!.id);
    expect(await mintDownload(db(), { actor, organisationId: org.id, pageId: file.pageId, version: 1 })).toMatchObject({ ok: true });
    const recent = await page("Recent", "Still restorable.\n");

    await trashPage(db(), person, old);
    await trashPage(db(), person, file.pageId);
    await trashPage(db(), person, recent);
    await trashedDaysAgo([old, oldChild], 31);
    await trashedDaysAgo([file.pageId], 45);
    await trashedDaysAgo([recent], 29);
    const doomed = [old, oldChild, file.pageId];
    expect(await db().select().from(fileTexts).where(eq(fileTexts.versionId, fileVersion!.id))).toHaveLength(1);

    const { removed } = await removeExpiredTrash();
    expect(removed).toEqual(expect.arrayContaining(doomed));
    expect(removed).not.toContain(recent);
    expect(removed).not.toContain(live);

    expect(await db().select({ id: pages.id }).from(pages).where(inArray(pages.id, [...doomed, recent, live]))).toEqual(expect.arrayContaining([{ id: recent }, { id: live }]));
    expect(await db().select().from(pages).where(inArray(pages.id, doomed))).toEqual([]);
    for (const [name, rows] of [
      ["versions", await db().select().from(versions).where(inArray(versions.pageId, doomed))],
      ["doc_state", await db().select().from(docState).where(inArray(docState.pageId, doomed))],
      ["doc_updates", await db().select().from(docUpdates).where(inArray(docUpdates.pageId, doomed))],
      ["links from them", await db().select().from(links).where(inArray(links.fromPageId, doomed))],
      ["page_search", await db().select().from(pageSearch).where(inArray(pageSearch.pageId, doomed))],
      ["blob_refs", await db().select().from(blobRefs).where(or(inArray(blobRefs.pageId, doomed), eq(blobRefs.versionId, fileVersion!.id)))],
      ["file_texts", await db().select().from(fileTexts).where(eq(fileTexts.versionId, fileVersion!.id))],
      ["transfer_links", await db().select().from(transferLinks).where(inArray(transferLinks.pageId, doomed))],
      ["favourites", await db().select().from(favourites).where(inArray(favourites.pageId, doomed))],
      ["page_visits", await db().select().from(pageVisits).where(inArray(pageVisits.pageId, doomed))],
    ] as const) {
      expect(rows, name).toEqual([]);
    }
    // A link to a removed page is unresolved now; the file's bytes wait for the sweeper.
    expect((await db().select({ to: links.toPageId }).from(links).where(eq(links.fromPageId, live)))[0]!.to).toBeNull();
    expect((await db().select({ since: blobs.unreferencedSince }).from(blobs).where(eq(blobs.hash, fileVersion!.blobHash!)))[0]!.since).not.toBeNull();

    const records = await db().select().from(audit).where(and(eq(audit.action, "page.removed"), inArray(audit.subjectId, doomed)));
    expect(records.map((r) => r.subjectId).sort()).toEqual([...doomed].sort());
    expect(records.every((r) => r.actorId === null && r.organisationId === org.id)).toBe(true);
    expect(records.find((r) => r.subjectId === old)!.detail).toMatchObject({ spaceId: space.id, versions: 3 });

    // What is gone cannot come back; what is inside its window still can.
    await expect(restorePage(db(), person, old)).rejects.toThrow(/does not exist, or you cannot open it/);
    await restorePage(db(), person, recent);
  });

  it("keeps a page whose child is still inside its window, and the child", async () => {
    const org = await seedOrg();
    const person = await seedPerson(org);
    const space = await seedSpace(org, { members: [[person.id, "manage"]] });
    const parent = await createPage(db(), person, { spaceId: space.id, title: "Parent" });
    const child = await createPage(db(), person, { spaceId: space.id, title: "Child", parentId: parent.id });
    await trashPage(db(), person, parent.id);
    await trashedDaysAgo([parent.id], 40);
    await trashedDaysAgo([child.id], 10);
    const { removed } = await removeExpiredTrash();
    expect(removed).not.toContain(parent.id);
    expect(removed).not.toContain(child.id);
    expect(await db().select({ id: pages.id }).from(pages).where(inArray(pages.id, [parent.id, child.id]))).toHaveLength(2);
  });
});
