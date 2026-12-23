/**
 * A page a room or a share pins is kept, and every page above it, since a page goes only with all of its
 * children. The page locks (ascending id) come before the space's tree lock, which a restore takes too, so
 * a page restored at the last moment is restored or gone, never half. What is expired is read again under
 * the locks. Versions go only inside `SET LOCAL library.purge = 'on'`.
 */
import { and, eq, inArray, lt, or, sql } from "drizzle-orm";
import { getDb, type Db, type Tx } from "@/lib/db/client";
import { lockPages } from "@/lib/doc/log";
import { audit, blobRefs, clashes, docState, docUpdates, fileTexts, links, pages, pageSearch, transferLinks, versions, writeReceipts } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { trashCutoff } from "@/lib/pages/queries";
import { lockSpace } from "@/lib/pages/write";
import { pinnedPages } from "./pins";
import { purgeFileDerived } from "./seams";

const expired = () => lt(pages.trashedAt, trashCutoff());

export async function removeExpiredTrash(db: Db = getDb()): Promise<{ removed: string[] }> {
  const due = await db.selectDistinct({ spaceId: pages.spaceId }).from(pages).where(expired());
  const removed: string[] = [];
  for (const { spaceId } of due) removed.push(...(await removeInSpace(db, spaceId)));
  return { removed };
}

async function removeInSpace(db: Db, spaceId: string): Promise<string[]> {
  const candidates = (await db.select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, spaceId), expired()))).map((r) => r.id);
  if (!candidates.length) return [];
  return db.transaction(async (tx) => {
    await lockPages(tx, candidates);
    await lockSpace(tx, spaceId);
    const rows = await tx
      .select({ id: pages.id, organisationId: pages.organisationId, trashedAt: pages.trashedAt })
      .from(pages)
      .where(and(inArray(pages.id, candidates), eq(pages.spaceId, spaceId), expired()));
    const pinned = new Set(await pinnedPages(tx, rows.map((r) => r.id)));
    const doomed = new Set(rows.filter((r) => !pinned.has(r.id)).map((r) => r.id));
    // A page goes only with every child it has: a child kept (pinned, restorable, or live) keeps its parent.
    const children = await tx.select({ id: pages.id, parentId: pages.parentId }).from(pages).where(inArray(pages.parentId, rows.map((r) => r.id)));
    for (let changed = true; changed; ) {
      changed = false;
      for (const c of children) {
        if (!doomed.has(c.parentId!) || doomed.has(c.id)) continue;
        doomed.delete(c.parentId!);
        changed = true;
      }
    }
    const ids = [...doomed];
    if (!ids.length) return [];

    const gone = await deletePagesForGood(tx, ids, new Map(rows.map((r) => [r.id, r.organisationId])));
    await tx.insert(audit).values(
      rows
        .filter((r) => doomed.has(r.id))
        .map((r) => ({
          id: newId("aud"),
          organisationId: r.organisationId,
          actorId: null,
          action: "page.removed",
          subjectKind: "page",
          subjectId: r.id,
          reason: "In the trash past its 30 days",
          detail: { spaceId, trashedAt: r.trashedAt!.toISOString(), versions: gone.get(r.id) ?? 0 },
        })),
    );
    return ids;
  });
}

/**
 * The caller holds the pages' locks and writes the audit rows. Answers how many versions went with each
 * page.
 */
export async function deletePagesForGood(tx: Tx, ids: string[], organisationOf: ReadonlyMap<string, string>): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  await tx.execute(sql`SET LOCAL library.purge = 'on'`);
  // What points at the pages and their versions goes first: 0001's keys on these do not cascade.
  await tx.delete(clashes).where(inArray(clashes.pageId, ids));
  await tx.delete(links).where(inArray(links.fromPageId, ids));
  await tx.update(links).set({ toPageId: null }).where(inArray(links.toPageId, ids));
  await tx.delete(pageSearch).where(inArray(pageSearch.pageId, ids));
  await tx.delete(docUpdates).where(inArray(docUpdates.pageId, ids));
  await tx.delete(docState).where(inArray(docState.pageId, ids));
  await tx.delete(writeReceipts).where(inArray(writeReceipts.pageId, ids));
  await tx.delete(transferLinks).where(inArray(transferLinks.pageId, ids));
  const gone = await tx.select({ id: versions.id, pageId: versions.pageId, hash: versions.blobHash }).from(versions).where(inArray(versions.pageId, ids));
  const versionIds = gone.map((v) => v.id);
  await tx.delete(blobRefs).where(or(inArray(blobRefs.pageId, ids), versionIds.length ? inArray(blobRefs.versionId, versionIds) : undefined));
  if (versionIds.length) await tx.delete(fileTexts).where(inArray(fileTexts.versionId, versionIds));
  for (const v of gone) {
    if (v.hash) await purgeFileDerived(tx, { organisationId: organisationOf.get(v.pageId)!, pageId: v.pageId, versionId: v.id, hash: v.hash });
  }
  await tx.delete(versions).where(inArray(versions.pageId, ids));
  await tx.delete(pages).where(inArray(pages.id, ids));
  const counts = new Map<string, number>();
  for (const v of gone) counts.set(v.pageId, (counts.get(v.pageId) ?? 0) + 1);
  return counts;
}
