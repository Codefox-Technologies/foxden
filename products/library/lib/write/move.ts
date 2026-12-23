/**
 * Without its history a page keeps only its latest version, since older drafts were never meant for the
 * new space's readers. Lacking the edit right in either space is answered as one that does not exist.
 * Lock order: every moved page in ascending id, then both spaces' rows `FOR SHARE`, then both tree locks;
 * the pages under it are read again under those, and the move starts again if the set changed.
 * A page open in an editor is refused: `roomKey`, not the state, says so, and the move holds it
 * exclusively so no room opens until it commits. Every share and share link is revoked. Keys stay behind.
 * The `movedPage` seam runs first, while the dropped versions are still there to read.
 */
import { and, asc, desc, eq, inArray, isNotNull, lt, max, ne, sql } from "drizzle-orm";
import * as Y from "yjs";
import { spaceRightIncludes } from "@codefox/shared/access";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import { roomKey, SESSION_GRACE_MS } from "@/lib/collab/hooks";
import { markdownToYDoc } from "@/lib/doc/codec";
import { lockPages, rewriteLog, type DocState } from "@/lib/doc/log";
import { audit, blobRefs, clashes, docState, fileTexts, links, pages, spaces, transferLinks, versions } from "@/lib/db/schema";
import { imagesShownIn } from "@/lib/files/upload";
import { eachOf, type BulkOutcome } from "@/lib/bulk";
import { newId } from "@/lib/ids";
import { rewriteLinksToMoved } from "@/lib/links/rename";
import { key, lockLinks, resolveTitles } from "@/lib/links/write";
import { keyBetween } from "@/lib/pages/order";
import { lockSpace } from "@/lib/pages/write";
import { indexDocVersion, indexFileVersion } from "@/lib/search/index";
import { mirroredRefusal, spaceMirrorPlace } from "@/lib/mirror/source";
import { getSpace, type Viewer } from "@/lib/spaces/access";
import { pageAccess, type Actor } from "./access";
import { revokeShares, sharesOn, type PageShare } from "./pins";
import { movedPage, purgeFileDerived } from "./seams";
import { latestVersion } from "./versions";
import { changeBy, type ChangeBy } from "@/lib/changes/by";

/** The person moving: who they are to the shell's reads (`Viewer`) and to the write path (`Actor`). */
export type Mover = Viewer & Actor;

type MoveRefusal = { ok: false; reason: "not-found" | "same-space" | "open" | "busy" | "mirrored"; message: string };
/** A link by title, in a page that did not move, that named a moved page in the space it left and now names nothing. */
export type LinkLeft = { fromPageId: string; ordinal: number };
/** Each is absent when there were none. */
export type MoveResult = { ok: true; pages: string[]; versionsDropped: number; keysDropped?: string[]; linksLeft?: LinkLeft[] } | MoveRefusal;

const NOT_FOUND: MoveResult = { ok: false, reason: "not-found", message: "That page does not exist, or you cannot open it." };
const NO_SPACE: MoveResult = { ok: false, reason: "not-found", message: "That space does not exist, or you cannot add pages to it." };
const RETRY = Symbol("retry");

async function subtree(db: DbOrTx, pageId: string): Promise<Array<{ id: string; title: string; key: string | null }>> {
  return (await db.execute(sql`
    WITH RECURSIVE down AS (
      SELECT id, title, key, 0 AS depth FROM pages WHERE id = ${pageId}
      UNION ALL
      SELECT p.id, p.title, p.key, down.depth + 1 FROM pages p JOIN down ON p.parent_id = down.id WHERE p.trashed_at IS NULL
    )
    SELECT id, title, key FROM down ORDER BY depth, id`)) as unknown as Array<{ id: string; title: string; key: string | null }>;
}

const openRefusal = (title: string, state: DocState["state"]): MoveRefusal => ({
  ok: false,
  reason: "open",
  message:
    state === "clash"
      ? `"${title}" has a clash between live edits and an earlier write to resolve first, so it cannot move now.`
      : `"${title}" is open in the editor, so it cannot move now. Try again once everyone has left it.`,
});

/** How long a move waits for a live page's session to end: its grace period, and a little more. */
const MOVE_WAITS_MS = SESSION_GRACE_MS + 2_000;

export interface MovePlan {
  /** The page and every live page under it, which move together; a key each has stays behind (0047). */
  pages: Array<{ id: string; title: string; key: string | null }>;
  earlierVersions: number;
  shares: PageShare[];
  /** Why it cannot move until someone acts (a clash to resolve), or null. */
  refusal: string | null;
  /** A page open in the editor now, which the move waits a moment for, or null. */
  open: string | null;
}

/** What moving this page would take and drop, for the mover to see before confirming; null when they may not move it. */
export async function planMove(person: Mover, pageId: string, db: Db = getDb()): Promise<MovePlan | null> {
  const access = await pageAccess(db, { organisationId: person.organisationId, actor: person, pageId });
  if (!access || access.right === "read" || access.mirror) return null;
  const moving = await subtree(db, pageId);
  const ids = moving.map((p) => p.id);
  const [counts] = await db
    .select({ all: sql<number>`count(*)::int`, pages: sql<number>`count(DISTINCT ${versions.pageId})::int` })
    .from(versions)
    .where(inArray(versions.pageId, ids));
  const busy = await db.select({ pageId: docState.pageId, state: docState.state }).from(docState).where(and(inArray(docState.pageId, ids), sql`${docState.state} <> 'idle'`));
  const title = (state: string) => moving.find((p) => p.id === busy.find((b) => b.state === state)?.pageId)?.title ?? null;
  const clash = title("clash");
  return {
    pages: moving,
    earlierVersions: counts!.all - counts!.pages,
    shares: await sharesOn(db, ids),
    refusal: clash ? openRefusal(clash, "clash").message : null,
    open: title("live"),
  };
}

/** Waits up to `ms` for every live page among these to go idle and close; a page in clash will not by waiting. */
async function untilClosed(db: Db, pageIds: string[], ms: number): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
    const live = await db.select({ pageId: docState.pageId }).from(docState).where(and(inArray(docState.pageId, pageIds), eq(docState.state, "live"))).limit(1);
    if (!live.length && (await db.transaction(async (tx) => (await openInRoom(tx, pageIds)) === null))) return;
  }
}

/** The first of these pages a collab room holds open (its room key is taken), or null. Takes every free key until the transaction ends. */
async function openInRoom(tx: Tx, pageIds: string[]): Promise<string | null> {
  for (const id of pageIds) {
    const [key] = await tx.execute<{ free: boolean }>(sql`SELECT pg_try_advisory_xact_lock(${roomKey(id)}) AS free`);
    if (!key?.free) return id;
  }
  return null;
}

/**
 * `precondition` runs in the move's transaction once the pages are locked, and its false refuses the move
 * (`busy`), so what it checks cannot change in between.
 */
export async function moveToSpace(
  input: { person: Mover; pageId: string; spaceId: string; withHistory: boolean; waitMs?: number; by?: ChangeBy; precondition?: (tx: Tx) => Promise<boolean> },
  db: Db = getDb(),
): Promise<MoveResult> {
  const { person, pageId } = input;
  const at = { organisationId: person.organisationId, actor: { id: person.id, kind: person.kind }, pageId };
  const access = await pageAccess(db, at);
  if (!access) return NOT_FOUND;
  // A mirrored page stays where its mirror put it, and nothing moves into a mirror.
  if (access.mirror) return { ok: false, reason: "mirrored", message: mirroredRefusal(access.mirror) };
  if (access.right === "read") return NOT_FOUND;
  const destination = await getSpace(db, person, { id: input.spaceId });
  if (destination?.kind === "mirrored") return { ok: false, reason: "mirrored", message: mirroredRefusal(await spaceMirrorPlace(db, destination.id)) };
  if (!destination || !spaceRightIncludes(destination.right, "edit")) return NO_SPACE;
  const from = access.page.spaceId;
  if (destination.id === from) return { ok: false, reason: "same-space", message: "The page is already in that space." };

  for (let attempt = 0; attempt < 3; attempt++) {
    const moving = await subtree(db, pageId);
    await untilClosed(db, moving.map((p) => p.id), input.waitMs ?? MOVE_WAITS_MS);
    const result = await db.transaction(async (tx): Promise<MoveResult | typeof RETRY> => {
      const states = await lockPages(tx, moving.map((p) => p.id));
      if (input.precondition && !(await input.precondition(tx))) return { ok: false, reason: "busy", message: "The page changed while it was being moved, so it stays where it is." };
      const both = [from, destination.id].sort();
      await tx.select({ id: spaces.id }).from(spaces).where(inArray(spaces.id, both)).orderBy(asc(spaces.id)).for("share");
      for (const id of both) await lockSpace(tx, id);
      // Who the changes feed names: the mover, unless the caller says more (an MCP tool says how, and its session).
      await changeBy(tx, input.by ?? person);
      const now = await subtree(tx, pageId);
      if (now.length !== moving.length || now.some((p) => !moving.find((m) => m.id === p.id))) return RETRY;

      // The rights again, under the locks: a manager may have changed them since the check above.
      const still = await pageAccess(tx, at);
      if (!still || still.right === "read" || still.page.spaceId !== from) return NOT_FOUND;
      const there = await getSpace(tx, person, { id: destination.id });
      if (!there || !spaceRightIncludes(there.right, "edit")) return NO_SPACE;
      const open = states.find((s) => s.state !== "idle");
      if (open) return openRefusal(moving.find((p) => p.id === open.pageId)!.title, open.state);
      const onScreen = await openInRoom(tx, moving.map((p) => p.id));
      if (onScreen) return openRefusal(moving.find((p) => p.id === onScreen)!.title, "live");

      const ids = moving.map((p) => p.id);
      // Comments and proposals see each page before anything of it moves or goes (lib/write/seams.ts).
      for (const id of ids) await movedPage(tx, { organisationId: person.organisationId, pageId: id, fromSpaceId: from, toSpaceId: destination.id, withHistory: input.withHistory });
      let versionsDropped = 0;
      if (!input.withHistory) {
        await tx.execute(sql`SET LOCAL library.purge = 'on'`);
        for (const state of states) versionsDropped += await keepLatestOnly(tx, state);
      }
      await revokeShares(tx, ids);
      // Trashed pages under it stay in the old space's trash, at its top level.
      await tx.update(pages).set({ parentId: null }).where(and(inArray(pages.parentId, ids), sql`${pages.trashedAt} IS NOT NULL`));
      const [last] = await tx.select({ key: max(pages.sortKey) }).from(pages).where(and(eq(pages.spaceId, destination.id), sql`${pages.parentId} IS NULL`));
      const sortKey = keyBetween(last?.key ?? null, null);
      // One statement, so the parent links (a composite key on the space) hold at its end. A key is its space's name
      // for a page (0047), so each one stays behind: the move screen said so first.
      const keysDropped = now.flatMap((p) => (p.key ? [p.key] : []));
      await tx
        .update(pages)
        .set({
          spaceId: destination.id,
          key: null,
          parentId: sql`CASE WHEN ${pages.id} = ${pageId} THEN NULL ELSE ${pages.parentId} END`,
          sortKey: sql`CASE WHEN ${pages.id} = ${pageId} THEN ${sortKey} ELSE ${pages.sortKey} END`,
        })
        .where(inArray(pages.id, ids));
      const linksLeft = await resolveLinksToAgain(tx, person.organisationId, ids, destination.id);
      for (const id of ids) await indexLatest(tx, person.organisationId, id);
      await tx.insert(audit).values({
        id: newId("aud"),
        organisationId: person.organisationId,
        actorId: person.id,
        action: "page.moved",
        subjectKind: "page",
        subjectId: pageId,
        detail: { from, to: destination.id, pages: ids, withHistory: input.withHistory, versionsDropped, ...(keysDropped.length ? { keysDropped } : {}) },
      });
      return { ok: true, pages: ids, versionsDropped, ...(keysDropped.length ? { keysDropped } : {}), ...(linksLeft.length ? { linksLeft } : {}) };
    });
    if (result !== RETRY) return result;
  }
  return { ok: false, reason: "busy", message: "Pages under this one kept changing while it moved. Try again." };
}

/**
 * In the move's transaction, purge on, the page locked and idle. What cites an earlier version goes first.
 * The live doc's log is rewritten too, since it still holds what earlier sessions deleted.
 */
async function keepLatestOnly(tx: Tx, state: DocState): Promise<number> {
  const { pageId, organisationId } = state;
  const latest = await latestVersion(tx, pageId);
  if (!latest) return 0;
  const older = await tx
    .select({ id: versions.id, hash: versions.blobHash })
    .from(versions)
    .where(and(eq(versions.pageId, pageId), lt(versions.number, latest.number)));
  await tx.delete(clashes).where(eq(clashes.pageId, pageId));
  await tx.delete(links).where(and(eq(links.fromPageId, pageId), lt(links.fromVersion, latest.number)));
  if (older.length) {
    await tx.delete(blobRefs).where(inArray(blobRefs.versionId, older.map((v) => v.id)));
    await tx.delete(fileTexts).where(inArray(fileTexts.versionId, older.map((v) => v.id)));
  }
  await tx.delete(transferLinks).where(and(eq(transferLinks.pageId, pageId), eq(transferLinks.direction, "download"), lt(transferLinks.version, latest.number)));
  if (latest.markdown !== null) await dropImagesNotShown(tx, pageId, latest.markdown);
  for (const v of older) if (v.hash) await purgeFileDerived(tx, { organisationId, pageId, versionId: v.id, hash: v.hash });
  const opened = state.lastSeq > 0 || state.baseVersion !== null;
  if (opened && latest.markdown !== null) {
    const doc = markdownToYDoc(latest.markdown, new Y.Doc({ gc: true }));
    await rewriteLog(tx, pageId, Y.encodeStateAsUpdate(doc));
    doc.destroy();
  }
  if (opened) await tx.update(docState).set({ baseVersion: latest.number, updatedAt: sql`now()` }).where(eq(docState.pageId, pageId));
  const gone = await tx
    .delete(versions)
    .where(and(eq(versions.pageId, pageId), lt(versions.number, latest.number)))
    .returning({ id: versions.id });
  return gone.length;
}

/** The history that showed them is gone, so the new space's readers must not reach them. */
async function dropImagesNotShown(tx: Tx, pageId: string, markdown: string): Promise<void> {
  const shown = imagesShownIn(markdown);
  const held = await tx.select({ hash: blobRefs.hash }).from(blobRefs).where(eq(blobRefs.pageId, pageId));
  const gone = held.map((r) => r.hash).filter((h) => !shown.has(h));
  if (gone.length) await tx.delete(blobRefs).where(and(eq(blobRefs.pageId, pageId), inArray(blobRefs.hash, gone)));
}

/** Under each space's links lock. Answers those left naming nothing, in pages that did not move. */
async function resolveLinksToAgain(tx: Tx, organisationId: string, moved: string[], spaceId: string): Promise<LinkLeft[]> {
  const stale = await tx
    .select({ fromPageId: links.fromPageId, ordinal: links.ordinal, spaceId: links.targetSpaceId, title: links.targetTitle })
    .from(links)
    .where(and(inArray(links.toPageId, moved), isNotNull(links.targetTitle), isNotNull(links.targetSpaceId), ne(links.targetSpaceId, spaceId)));
  if (!stale.length) return [];
  await lockLinks(tx, stale.map((s) => s.spaceId!));
  const found = await resolveTitles(tx, organisationId, stale.map((s) => ({ spaceId: s.spaceId!, title: s.title! })));
  const left: LinkLeft[] = [];
  for (const s of stale) {
    const to = found.get(key(s.spaceId!, s.title!)) ?? null;
    await tx
      .update(links)
      .set({ toPageId: to })
      .where(and(eq(links.fromPageId, s.fromPageId), eq(links.ordinal, s.ordinal)));
    if (to === null && !moved.includes(s.fromPageId)) left.push({ fromPageId: s.fromPageId, ordinal: s.ordinal });
  }
  return left;
}

/** The page indexed again from its latest version (lib/search/index.ts), as a purge does it. */
async function indexLatest(tx: Tx, organisationId: string, pageId: string): Promise<void> {
  const [latest] = await tx
    .select({ id: versions.id, number: versions.number, markdown: versions.markdown })
    .from(versions)
    .where(eq(versions.pageId, pageId))
    .orderBy(desc(versions.number))
    .limit(1);
  if (latest?.markdown != null) await indexDocVersion(tx, { ...latest, markdown: latest.markdown, organisationId, pageId });
  else if (latest) await indexFileVersion(tx, { organisationId, versionId: latest.id });
}

/** A page under another picked one goes with it, so the caller sends the top of each pick. */
export function moveManyToSpace(
  input: { person: Mover; pageIds: readonly string[]; spaceId: string; withHistory: boolean; waitMs?: number },
  db: Db = getDb(),
): Promise<BulkOutcome> {
  const { pageIds, ...rest } = input;
  return eachOf(pageIds, async (pageId) => {
    const result = await moveToSpace({ ...rest, pageId }, db);
    if (!result.ok) throw new Error(result.message);
    if (result.linksLeft) await rewriteLinksToMoved(db, rest.person, { spaceId: rest.spaceId, links: result.linksLeft });
  });
}
