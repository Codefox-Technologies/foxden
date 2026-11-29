import { and, asc, eq, gt, isNull, max, sql } from "drizzle-orm";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { pages, spaces, versions, type PageKind } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { NotFoundError, requireSpaceRight, type Viewer } from "@/lib/spaces/access";
import { requireOpenSpace } from "@/lib/write/access";
import { eachOf, type BulkOutcome } from "@/lib/bulk";
import { watchWhatTheyWrote } from "@/lib/watches/auto";
import { changeBy } from "@/lib/changes/by";
import { keyBetween } from "./order";
import { keyHolder, KeyTakenError, pageKeyProblem } from "./keys";
import { getPage, TRASH_DAYS, trashCutoff, type PageView } from "./queries";

/**
 * What the shell's screens change in the page tree: create, rename, move within a space, trash and
 * restore. Each checks the viewer's right itself, so a caller cannot forget to, and checks it again
 * inside the transaction that makes the change (`editableLocked`).
 *
 * SEAM for the write path (W3): the one place a screen creates content is `firstVersion` below, a
 * direct insert of an empty version 1. At integration it becomes a call to `writePage`; nothing else
 * here writes a version, the doc log or a link. A rename does not rewrite links yet (§7.3: the old
 * title is kept as an alias, so `[[Old title]]` still resolves).
 */

export const MAX_TITLE = 200;

export function cleanTitle(raw: string): string {
  const title = raw.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
  if (!title) throw new Error("Give the page a title.");
  return title;
}

/** A page the viewer can edit, or a refusal: not found for one they cannot read, as for one that does not exist. */
async function editablePage(db: DbOrTx, viewer: Viewer, pageId: string): Promise<PageView> {
  const page = await getPage(db, viewer, pageId);
  if (!page) throw new NotFoundError();
  await requireSpaceRight(db, viewer, page.spaceId, "edit");
  return page;
}

/** Namespaces the tree lock's advisory key (the first of the pair). */
const TREE_LOCK = 874_233_910;

/**
 * Tree changes in one space queue behind each other, so two moves cannot make a cycle. On an advisory
 * lock, not the space's row: the row is the rights lock (settings take it `FOR UPDATE`, the write path
 * `FOR SHARE` after its page locks), and a tree change neither changes rights nor takes page locks,
 * so it stays out of that order altogether.
 */
export async function lockSpace(tx: Tx, spaceId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${TREE_LOCK}, hashtext(${spaceId}))`);
}

/**
 * The page again, inside the transaction that changes it: the right that `editablePage` found before the transaction
 * is read once more under the locks, as `moveToSpace` reads it (lib/write/move.ts), so a member removed, a space made
 * private, archived or deleted, or a page moved away between the check and the change stops the change. The space's
 * row is held `FOR SHARE` (the rights lock: a change to its rights or its state waits for this, or this finds it
 * made), then the tree lock, the order `moveToSpace` takes them in. Answers the page as it is now.
 */
async function editableLocked(tx: Tx, viewer: Viewer, page: Pick<PageView, "id" | "spaceId">): Promise<PageView> {
  await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, page.spaceId)).for("share");
  await lockSpace(tx, page.spaceId);
  const still = await editablePage(tx, viewer, page.id);
  if (still.spaceId !== page.spaceId) throw new Error("This page moved to another space while you were changing it. Open it again and try once more.");
  return still;
}

/** The key after the last of a parent's children, trashed ones included, so a restored page keeps its place. */
async function lastKey(tx: Tx, spaceId: string, parentId: string | null): Promise<string | null> {
  const [row] = await tx
    .select({ key: max(pages.sortKey) })
    .from(pages)
    .where(and(eq(pages.spaceId, spaceId), parentId ? eq(pages.parentId, parentId) : isNull(pages.parentId)));
  return row?.key ?? null;
}

/** SEAM (W3): a new doc's first version, empty, from the editor. */
async function firstVersion(tx: Tx, page: { id: string; organisationId: string; authorId: string }): Promise<void> {
  await tx.insert(versions).values({ id: newId("ver"), organisationId: page.organisationId, pageId: page.id, number: 1, markdown: "", authorIds: [page.authorId], channel: "editor" });
}

/**
 * A new doc page at the end of its parent's children (or the space's top level), with an empty first
 * version. `folder` makes it to hold pages (New folder): it opens as a folder until it has text.
 */
export async function createPage(db: DbOrTx, viewer: Viewer, input: { spaceId: string; parentId?: string | null; title: string; folder?: boolean; artifact?: boolean }): Promise<{ id: string }> {
  const place = await newPagePlace(db, viewer, input);
  return db.transaction(async (tx) => {
    // An artifact (§10) has no version until its first save: its page opens on the source editor.
    if (input.artifact) return { id: await insertPage(tx, { organisationId: viewer.organisationId, ...place, kind: "artifact" }) };
    const id = await insertPage(tx, { organisationId: viewer.organisationId, ...place, kind: "doc", madeAsFolder: input.folder });
    await firstVersion(tx, { id, organisationId: viewer.organisationId, authorId: viewer.id });
    // You watch what you create (§9; lib/watches/auto.ts): this first version is no write event, so it is said here.
    await watchWhatTheyWrote(tx, { organisationId: viewer.organisationId, pageId: id, authorIds: [viewer.id], channel: "editor" });
    return { id };
  });
}

/** Where a new page may go, checked: a space the viewer can edit, and a live parent in it. Refuses as not found otherwise. */
export async function newPagePlace(db: DbOrTx, viewer: Viewer, input: { spaceId: string; parentId?: string | null; title: string }): Promise<{ spaceId: string; parentId: string | null; title: string }> {
  const title = cleanTitle(input.title);
  await requireSpaceRight(db, viewer, input.spaceId, "edit");
  const parentId = input.parentId || null;
  await checkParent(db, viewer, input.spaceId, parentId);
  return { spaceId: input.spaceId, parentId, title };
}

/** A new page's parent: a live page the viewer can read, in the same space; anything else is not found. */
export async function checkParent(db: DbOrTx, viewer: Viewer, spaceId: string, parentId: string | null): Promise<void> {
  if (!parentId) return;
  const parent = await getPage(db, viewer, parentId);
  if (!parent || parent.spaceId !== spaceId || parent.trashedAt) throw new NotFoundError();
}

/**
 * A new page's row, at the end of its parent's children, under the space's tree lock, in the caller's
 * transaction; the caller has checked the right and the parent, and writes its first version. The MCP
 * `save_page` writes that version through the write path in the same transaction, so a refused write
 * leaves no page behind (`lib/mcp/save.ts`). An importer may give the id it minted already, so the links
 * its plan wrote name the page before it is made (`lib/import/tree.ts`).
 */
export async function insertPage(
  tx: Tx,
  input: { organisationId: string; spaceId: string; parentId: string | null; title: string; kind: PageKind; madeAsFolder?: boolean; key?: string | null; id?: string },
): Promise<string> {
  // The space's row before its tree lock, the order the write path keeps (lib/write/move.ts).
  await requireOpenSpace(tx, { spaceId: input.spaceId });
  await lockSpace(tx, input.spaceId);
  // A key a live page here has already (0047): the caller answers with that page (`KeyTakenError`), never a second one.
  const holder = input.key ? await keyHolder(tx, input.spaceId, input.key) : null;
  if (holder) throw new KeyTakenError(holder.id, input.key!);
  const id = input.id ?? newId("pge");
  const sortKey = keyBetween(await lastKey(tx, input.spaceId, input.parentId), null);
  await tx.insert(pages).values({ id, organisationId: input.organisationId, spaceId: input.spaceId, parentId: input.parentId, sortKey, kind: input.kind, title: cleanTitle(input.title), madeAsFolder: input.madeAsFolder ?? false, key: input.key ?? null });
  return id;
}

/**
 * Gives a live page its key in its space, or with null takes it away (0047), under the space's tree lock so a restore
 * or a new keyed page cannot take the same key meanwhile. The caller has decided who may; a key another live page
 * here has is refused with that page.
 */
export async function writePageKey(db: DbOrTx, page: { id: string; spaceId: string }, key: string | null): Promise<{ ok: true } | { ok: false; holder: { id: string; title: string } }> {
  try {
    return await db.transaction(async (tx) => {
      await lockSpace(tx, page.spaceId);
      const holder = key ? await keyHolder(tx, page.spaceId, key, page.id) : null;
      if (holder) return { ok: false as const, holder };
      await tx.update(pages).set({ key }).where(and(eq(pages.id, page.id), isNull(pages.trashedAt)));
      return { ok: true as const };
    });
  } catch (e) {
    // 0047's index, should anything have written the key without the lock.
    if (!isUniqueViolation(e) || !key) throw e;
    const holder = await keyHolder(db, page.spaceId, key, page.id);
    if (!holder) throw e;
    return { ok: false, holder };
  }
}

/**
 * Page info's key (0047): set, changed or (blank) taken away by the page's editors. A mirrored page has none. Its
 * screen calls it the page's fixed name, a person's word for what apps and agents save to, so its refusals do too.
 */
export async function setPageKey(db: DbOrTx, viewer: Viewer, pageId: string, raw: string): Promise<string | null> {
  const page = await editablePage(db, viewer, pageId);
  if (page.space.kind === "mirrored") throw new Error("A page from git has no fixed name: its path in the repository is its address.");
  if (page.trashedAt) throw new Error("Restore the page before changing its fixed name.");
  const key = raw.trim() || null;
  if (key !== null) {
    const problem = pageKeyProblem(key, "A fixed name");
    if (problem) throw new Error(problem);
  }
  if (key === page.key) return key;
  const done = await writePageKey(db, page, key);
  if (!done.ok) throw new Error(`“${done.holder.title}” in this space already has the fixed name “${key}”. Choose another, or take it off that page first.`);
  return key;
}

/** A new title; the old one is kept as an alias so links written to it still resolve (§7.3). */
export async function renamePage(db: DbOrTx, viewer: Viewer, pageId: string, rawTitle: string): Promise<void> {
  const title = cleanTitle(rawTitle);
  const found = await editablePage(db, viewer, pageId);
  if (found.title === title) return;
  await db.transaction(async (tx) => {
    const page = await editableLocked(tx, viewer, found);
    if (page.title === title) return;
    // The changes feed names who renamed it (lib/changes/by.ts).
    await changeBy(tx, viewer);
    await tx
      .update(pages)
      .set({
        title,
        aliases: sql`CASE WHEN ${page.title} = ANY(${pages.aliases}) THEN array_remove(${pages.aliases}, ${title}) ELSE array_append(array_remove(${pages.aliases}, ${title}), ${page.title}) END`,
      })
      .where(eq(pages.id, pageId));
  });
}

export interface MoveTarget {
  /** The new parent, in the same space, or null for the space's top level. */
  parentId: string | null;
  /** The sibling to land right after, null to land first, or left out to land last. */
  afterId?: string | null;
}

/**
 * Moves a page, and with it its children (§7.1), to another place in its own space. Moving to
 * another space is not here: by default it takes only the latest version and revokes every share
 * (§8.1), which belongs to the write path and the shares that do not exist yet.
 */
export async function movePage(db: DbOrTx, viewer: Viewer, pageId: string, target: MoveTarget): Promise<void> {
  const found = await editablePage(db, viewer, pageId);
  if (found.trashedAt) throw new Error("Restore the page before moving it.");
  await db.transaction(async (tx) => {
    const page = await editableLocked(tx, viewer, found);
    if (page.trashedAt) throw new Error("Restore the page before moving it.");
    await changeBy(tx, viewer);
    const live = (id: string) =>
      tx.select({ id: pages.id, parentId: pages.parentId, sortKey: pages.sortKey }).from(pages)
        .where(and(eq(pages.id, id), eq(pages.spaceId, page.spaceId), isNull(pages.trashedAt))).limit(1);
    if (target.parentId) {
      const [parent] = await live(target.parentId);
      if (!parent) throw new NotFoundError();
      // Under the lock, so a concurrent move cannot slip a cycle past the check.
      const cycle = (await tx.execute(sql`
        WITH RECURSIVE up AS (
          SELECT id, parent_id FROM pages WHERE id = ${target.parentId}
          UNION ALL
          SELECT p.id, p.parent_id FROM pages p JOIN up ON p.id = up.parent_id
        )
        SELECT 1 FROM up WHERE id = ${pageId} LIMIT 1`)) as unknown as unknown[];
      if (cycle.length) throw new Error("A page cannot move inside itself.");
    }
    const siblingOf = target.parentId ? eq(pages.parentId, target.parentId) : isNull(pages.parentId);
    const siblings = and(eq(pages.spaceId, page.spaceId), siblingOf, sql`${pages.id} <> ${pageId}`);
    let before: string | null = null;
    if (target.afterId === undefined) {
      const [last] = await tx.select({ key: max(pages.sortKey) }).from(pages).where(siblings);
      before = last?.key ?? null;
    } else if (target.afterId) {
      const [after] = await live(target.afterId);
      if (!after || after.parentId !== target.parentId) throw new NotFoundError();
      before = after.sortKey;
    }
    const [next] = await tx
      .select({ sortKey: pages.sortKey })
      .from(pages)
      .where(before === null ? siblings : and(siblings, gt(pages.sortKey, before)))
      .orderBy(asc(pages.sortKey))
      .limit(1);
    await tx.update(pages).set({ parentId: target.parentId, sortKey: keyBetween(before, next?.sortKey ?? null) }).where(eq(pages.id, pageId));
  });
}

/** Trashes a page and every live page under it at one instant, which is how restore knows they went together. */
export async function trashPage(db: DbOrTx, viewer: Viewer, pageId: string): Promise<void> {
  const found = await editablePage(db, viewer, pageId);
  if (found.trashedAt) return;
  await db.transaction(async (tx) => {
    const page = await editableLocked(tx, viewer, found);
    if (page.trashedAt) return;
    await changeBy(tx, viewer);
    await tx.execute(sql`
      WITH RECURSIVE down AS (
        SELECT id FROM pages WHERE id = ${pageId}
        UNION ALL
        SELECT p.id FROM pages p JOIN down ON p.parent_id = down.id WHERE p.trashed_at IS NULL
      )
      UPDATE pages SET trashed_at = now() WHERE id IN (SELECT id FROM down) AND trashed_at IS NULL`);
  });
}

/**
 * Restores a trashed page and what was trashed with it, within the window (§7.1). If its parent is
 * still in the trash, it comes back at the end of the space's top level instead.
 */
export async function restorePage(db: DbOrTx, viewer: Viewer, pageId: string): Promise<{ keysLeftOff: Array<{ pageId: string; title: string; key: string }> }> {
  const found = await editablePage(db, viewer, pageId);
  if (!found.trashedAt) return { keysLeftOff: [] };
  return db.transaction(async (tx) => {
    const page = await editableLocked(tx, viewer, found);
    if (!page.trashedAt) return { keysLeftOff: [] };
    await changeBy(tx, viewer);
    const [row] = await tx
      .select({ trashedAt: pages.trashedAt })
      .from(pages)
      .where(and(eq(pages.id, pageId), gt(pages.trashedAt, trashCutoff())));
    if (!row?.trashedAt) throw new Error(`A page can be restored for ${TRASH_DAYS} days after it is trashed.`);
    if (page.parentId) {
      const [parent] = await tx.select({ trashedAt: pages.trashedAt }).from(pages).where(eq(pages.id, page.parentId));
      if (parent?.trashedAt) {
        const sortKey = keyBetween(await lastKey(tx, page.spaceId, null), null);
        await tx.update(pages).set({ parentId: null, sortKey }).where(eq(pages.id, pageId));
      }
    }
    // Compared in SQL: a JS Date keeps milliseconds, and trashed_at has microseconds.
    const restoring = sql`
      WITH RECURSIVE root AS (SELECT trashed_at FROM pages WHERE id = ${pageId}),
      down AS (
        SELECT id FROM pages WHERE id = ${pageId}
        UNION ALL
        SELECT p.id FROM pages p JOIN down ON p.parent_id = down.id WHERE p.trashed_at = (SELECT trashed_at FROM root)
      )`;
    // A key a live page here took while these were in the trash stays with that page: each comes back without it (0047).
    const leftOff = (await tx.execute(sql`${restoring},
      taken AS (
        SELECT t.id, t.key FROM pages t
         WHERE t.id IN (SELECT id FROM down) AND t.key IS NOT NULL
           AND EXISTS (SELECT 1 FROM pages o WHERE o.space_id = t.space_id AND o.key = t.key AND o.trashed_at IS NULL)
      )
      UPDATE pages t SET key = NULL FROM taken WHERE t.id = taken.id
      RETURNING t.id, t.title, taken.key AS was`)) as unknown as Array<{ id: string; title: string; was: string }>;
    await tx.execute(sql`${restoring} UPDATE pages SET trashed_at = NULL WHERE id IN (SELECT id FROM down)`);
    return { keysLeftOff: leftOff.map((r) => ({ pageId: r.id, title: r.title, key: r.was })) };
  });
}

/**
 * A list's picked pages to the trash (den canon v9, 7.5), each as `trashPage` takes one: its own edit check, and
 * what is inside it goes with it. A page that went with one picked before it is already there, and counts as done.
 */
export function trashPages(db: DbOrTx, viewer: Viewer, pageIds: readonly string[]): Promise<BulkOutcome> {
  return eachOf(pageIds, (id) => trashPage(db, viewer, id));
}

/** The batch's Undo: each page back as `restorePage` brings one, with what was trashed with it, and the keys left off. */
export async function restorePages(db: DbOrTx, viewer: Viewer, pageIds: readonly string[]): Promise<BulkOutcome & { keysLeftOff: Array<{ pageId: string; title: string; key: string }> }> {
  const keysLeftOff: Array<{ pageId: string; title: string; key: string }> = [];
  const outcome = await eachOf(pageIds, async (id) => keysLeftOff.push(...(await restorePage(db, viewer, id)).keysLeftOff));
  return { ...outcome, keysLeftOff };
}
