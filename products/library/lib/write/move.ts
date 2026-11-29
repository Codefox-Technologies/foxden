/**
 * Moving a page to another space (design §8.1): one action that takes the page and every live page
 * under it. By default each page keeps only its latest version, because its history may hold drafts
 * the new space's readers were never meant to see; the mover may bring the history instead.
 *
 * - **Who may.** Edit in the page's space and edit in the destination. Lacking either is answered
 *   exactly as a page or space that does not exist (§7.5).
 * - **Lock order** (lib/doc/log.ts): every moved page's lock first, in ascending id (`lockPages`),
 *   then both spaces' rows `FOR SHARE` (the rights lock the write path takes, so a rights change waits
 *   for the move), then both spaces' tree locks (`lockSpace`), each pair in ascending id. The pages
 *   under it are read again under the tree lock; if a page was made or moved in meanwhile, the move
 *   starts again with the new set.
 * - **Not while open.** A page that is open in a collab process (its room holds the page's room key,
 *   `roomKey`), live or in clash is refused by name: a move would change who may read it under the
 *   people editing it, and a move without its history would reset their editors. The room key, not
 *   the state, says whether it is on a screen; the move takes it exclusively for its transaction, so
 *   no room opens the page until the move has committed. A session ends `SESSION_GRACE_MS` after its
 *   last browser leaves (the mover's included), so a move first waits that long (and a little more)
 *   for an open page to close.
 * - **Without its history,** each page keeps its latest version and nothing older: the earlier
 *   versions, and the clashes that cite them, are deleted inside `SET LOCAL library.purge = 'on'`,
 *   and a live doc's log, which still holds what earlier sessions typed and deleted, is rewritten from
 *   the latest version (`rewriteLog`, which moves the epoch on so a browser discards its cached copy).
 *   A doc's dropped-in images that the latest version does not show were in the history only, and go
 *   with it (`dropImagesNotShown`).
 * - Trashed pages under it stay in the old space's trash, at its top level, and restore there.
 * - **Shares.** Moving revokes every share and share link on the pages, and the mover sees them first
 *   (`sharesOn`, `revokeShares` in ./pins.ts: none until shares arrive in phase 2).
 * - **Links and search** (lib/links/write.ts, lib/search/index.ts). 0006's trigger moves each page's
 *   search row to its new space and lets it claim links there waiting for its title. Each moved page is
 *   then indexed again from its latest version, so its own `[[Title]]` links resolve in its new space
 *   and its search row names only the authors of the versions it kept. A link written elsewhere to a
 *   moved page by title named the space it was in, so it is resolved there again: to another page of
 *   that title, or to nothing. Those left naming nothing are the move's answer (`linksLeft`), and the
 *   caller has lib/links/rename.ts rewrite them to name the page in its new space, as a rename's links
 *   are (`rewriteLinksToMoved`). A link to it by its address still reaches it.
 * - **Comments and proposals** (phase 3): each moved page is handed to the `movedPage` seam first, while
 *   the versions a move without its history drops are still there to read.
 * - **Keys** (0047) stay behind: a key is its space's name for a page, so each moved page arrives without one, and
 *   the move screen names them first.
 * - The move is audited, with what it dropped (how many versions, never their text, and the keys).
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

export type MoveRefusal = { ok: false; reason: "not-found" | "same-space" | "open" | "busy" | "mirrored"; message: string };
/** A link by title, in a page that did not move, that named a moved page in the space it left and now names nothing. */
export type LinkLeft = { fromPageId: string; ordinal: number };
/**
 * `keysDropped`: the moved pages' keys, which stayed behind (0047); absent when none had one. `linksLeft`: the links
 * the move left naming nothing (`LinkLeft`), for `rewriteLinksToMoved`; absent when there were none.
 */
export type MoveResult = { ok: true; pages: string[]; versionsDropped: number; keysDropped?: string[]; linksLeft?: LinkLeft[] } | MoveRefusal;

const NOT_FOUND: MoveResult = { ok: false, reason: "not-found", message: "That page does not exist, or you cannot open it." };
const NO_SPACE: MoveResult = { ok: false, reason: "not-found", message: "That space does not exist, or you cannot add pages to it." };
const RETRY = Symbol("retry");

/** The page and every live page under it, root first, each with its key (0047): what a move takes. */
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
export const MOVE_WAITS_MS = SESSION_GRACE_MS + 2_000;

export interface MovePlan {
  /** The page and every live page under it, which move together; a key each has stays behind (0047). */
  pages: Array<{ id: string; title: string; key: string | null }>;
  /** How many versions a move without the history deletes. */
  earlierVersions: number;
  /** What the move revokes (§8.1). */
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
 * Moves the page, and every live page under it, to the top level of another space, at the end.
 * `waitMs` is how long it waits for a page open in the editor to close first (`MOVE_WAITS_MS`).
 * `precondition`, where a caller gives one (the brain's move of a call page, lib/brain/listen/file.ts), runs in the
 * move's transaction as soon as the pages are locked, and its false refuses the move (`busy`), nothing moved:
 * what it checks cannot change under the lock between its check and the move. No other caller passes one.
 */
export async function moveToSpace(
  input: { person: Mover; pageId: string; spaceId: string; withHistory: boolean; waitMs?: number; by?: ChangeBy; precondition?: (tx: Tx) => Promise<boolean> },
  db: Db = getDb(),
): Promise<MoveResult> {
  const { person, pageId } = input;
  const at = { organisationId: person.organisationId, actor: { id: person.id, kind: person.kind }, pageId };
  const access = await pageAccess(db, at);
  if (!access) return NOT_FOUND;
  // A mirrored page stays where its mirror put it, and nothing moves into a mirror (§5.7).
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
 * Leaves the page with its latest version only, in the move's transaction (purge on, page locked and
 * idle). What cites an earlier version goes first: its clashes, links indexed from it, the live doc's
 * log and base (rewritten from the latest version wherever the page was ever opened), and for a file
 * what lib/files/purge.ts takes from a purged version: its reference to its bytes (so the sweeper can
 * reclaim them), its extracted text, its unused download links and the `purgeFileDerived` seam.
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

/**
 * A doc's references to the images dropped into it (held by the page itself, §5.4) that `markdown`, the
 * version it keeps, does not show: the history that showed them is gone, so the new space's readers
 * must not reach them (security review S5). The blob trigger marks bytes nothing else refers to.
 */
async function dropImagesNotShown(tx: Tx, pageId: string, markdown: string): Promise<void> {
  const shown = imagesShownIn(markdown);
  const held = await tx.select({ hash: blobRefs.hash }).from(blobRefs).where(eq(blobRefs.pageId, pageId));
  const gone = held.map((r) => r.hash).filter((h) => !shown.has(h));
  if (gone.length) await tx.delete(blobRefs).where(and(eq(blobRefs.pageId, pageId), inArray(blobRefs.hash, gone)));
}

/**
 * Links written elsewhere to the moved pages by title, in a space they have left, resolved again in
 * the space each names (under its links lock, as lib/links/write.ts resolves): to another page of that
 * title there, or to nothing. Answers those left naming nothing, in pages that did not move (a moved
 * page's own links are indexed again in its new space just after).
 */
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

/**
 * A list's picked pages to another space (den canon v9, 7.5), each as `moveToSpace` moves one, with the pages under
 * it and every check it makes; a refusal (a mirror, an open editor, no right there) is that page's alone. A page
 * under another picked one goes with it, so the caller sends the top of each pick. The links each move leaves naming
 * nothing are rewritten to its new space, as the move screen's are (`rewriteLinksToMoved`).
 */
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
