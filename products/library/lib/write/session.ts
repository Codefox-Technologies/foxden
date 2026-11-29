/**
 * The live session's side of the page state machine (design §6.3, §6.6): the real implementation of
 * the collab service's `SessionHooks`, and the gate every browser edit goes through.
 *
 * The collab service has checked the collab token (who may edit which page) before it calls any of
 * these, so none of them decides access. Each runs in one transaction under the page lock.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, type Db, type Tx } from "@/lib/db/client";
import { appendUpdates, withPageLock, type DocState } from "@/lib/doc/log";
import { docState, pages } from "@/lib/db/schema";
import { closedSpaceOf, SpaceClosedError } from "./access";
import { resolveAgreedClashes } from "./clash";
import { editTooLarge, readLiveDoc, writeLiveDoc } from "./doc";
import type { SessionHooks } from "@/lib/collab/hooks";
import { cutVersion, latestVersion, saveVersion, tellEditorsUnsaved } from "./versions";

export function createSessionHooks(db: Db = getDb()): SessionHooks {
  return {
    open: (pageId) => openSession(db, pageId),
    appendEdit: (input) => appendEdit(db, input),
    // Idle answers `unchanged`: an idle doc's text is already its latest version.
    save: (pageId, by) => saveVersion(db, pageId, by),
    cut: (pageId, by) => endSession(db, pageId, by, { stayLive: true }),
    end: (pageId, by) => endSession(db, pageId, by),
  };
}

/**
 * Someone opens the page: idle becomes live on the latest version, carrying into the live doc any
 * version written while it was idle (outside writes to an idle page make versions only). Live and
 * clash are joined as they are.
 */
export function openSession(db: Db, pageId: string): Promise<void> {
  return withPageLock(db, pageId, async (tx, state) => {
    if (state.state !== "idle") return;
    const latest = await latestVersion(tx, pageId);
    if (latest && latest.number !== state.baseVersion && latest.markdown !== null) {
      const doc = await readLiveDoc(tx, pageId);
      // An import from someone who is nobody here has no author of its own: its importer stands in.
      await writeLiveDoc(tx, { organisationId: state.organisationId, pageId, authorId: (latest.authorIds[0] ?? latest.importedBy)! }, doc, latest.markdown);
    }
    await tx.update(docState).set({ state: "live", baseVersion: latest?.number ?? null, updatedAt: sql`now()` }).where(eq(docState.pageId, pageId));
  });
}

/**
 * The session ends: live cuts a version (if anything changed) and goes idle; clash stays clash, and
 * its editors are told. With `stayLive` (nobody typed for the idle period, but the page is still on
 * someone's screen) the version is cut and the page stays live on it: an idle page's text is its
 * latest version, which an open editor's doc stops being the moment a write lands (§6.6).
 *
 * A session whose space is archived or deleted (0094) and whose doc differs from its base is left as it is, live and
 * uncut: no version is made in a closed space, and its text waits in the live doc until the space is restored, when
 * the next end cuts it. Archiving and deleting cut every open session first (`cutSessionsOf`), and no edit lands in a
 * closed space (`appendEdit`), so this is only a session from before either rule; it is never an error, so the
 * minute sweep (collab/sweep.ts) does not fail on it.
 */
export function endSession(db: Db, pageId: string, by: { authorIds: string[] }, opts: { stayLive?: boolean } = {}): Promise<void> {
  return withPageLock(db, pageId, async (tx, state) => {
    if (state.state === "clash") return tellEditorsUnsaved(tx, state, "end");
    if (state.state === "idle") return;
    try {
      await cutVersion(tx, state, by);
    } catch (err) {
      // Thrown before anything is written (`requireOpenSpace`), so the transaction is as it was.
      if (err instanceof SpaceClosedError) return;
      throw err;
    }
    if (!opts.stayLive) await tx.update(docState).set({ state: "idle", updatedAt: sql`now()` }).where(eq(docState.pageId, pageId));
  });
}

/**
 * Cuts every live session of a space's pages into a version and leaves each page idle, in the caller's transaction:
 * what archiving and deleting a space do before they close it (lib/spaces/lifecycle.ts), so nothing typed is lost and
 * no page is left live in a space that takes no version. The caller holds the page lock of every id in `locked`
 * (`lockPages`, taken before the space's row, the order every writer keeps) and then the space's row `FOR UPDATE`, so
 * no edit lands meanwhile (`appendEdit` holds the row `FOR SHARE`). Answers false, having changed nothing, when a page
 * outside `locked` is live: the caller starts again with it locked too. A page in clash stays in clash, as at any
 * session end. `fallbackAuthor` signs a version whose log names nobody (compacted away) on a page with no version.
 */
export async function cutSessionsOf(tx: Tx, spaceId: string, locked: DocState[], fallbackAuthor: string): Promise<boolean> {
  const live = await tx
    .select({ pageId: docState.pageId })
    .from(docState)
    .innerJoin(pages, eq(pages.id, docState.pageId))
    .where(and(eq(pages.spaceId, spaceId), eq(docState.state, "live")));
  const held = new Map(locked.map((s) => [s.pageId, s]));
  if (live.some((p) => !held.has(p.pageId))) return false;
  for (const { pageId } of live) {
    const state = held.get(pageId)!;
    // As the sweep names a session nobody is left to speak for: whoever wrote what the log holds, else the page's last authors.
    const [named] = await tx.execute<{ ids: string[] | null }>(sql`
      SELECT coalesce(
        (SELECT array_agg(DISTINCT author_id) FROM doc_updates WHERE page_id = ${pageId}),
        (SELECT author_ids FROM versions WHERE page_id = ${pageId} ORDER BY number DESC LIMIT 1)
      ) AS ids`);
    await cutVersion(tx, state, { authorIds: named?.ids?.length ? named.ids : [fallbackAuthor] });
  }
  if (live.length) await tx.update(docState).set({ state: "idle", updatedAt: sql`now()` }).where(inArray(docState.pageId, live.map((p) => p.pageId)));
  return true;
}

/** The pages of a space with a live session now: what `cutSessionsOf`'s caller locks first. */
export async function liveSessionsOf(db: Db | Tx, spaceId: string): Promise<string[]> {
  const rows = await db
    .select({ pageId: docState.pageId })
    .from(docState)
    .innerJoin(pages, eq(pages.id, docState.pageId))
    .where(and(eq(pages.spaceId, spaceId), eq(docState.state, "live")));
  return rows.map((r) => r.pageId);
}

export type EditResult = { ok: true; seqs: number[]; resolvedClashIds: string[] } | { ok: false; reason: "idle" | "epoch" | "too-large" | "closed" };

/**
 * A browser's edit (§6.6's "An edit" row). Appended while live or in clash, where it may resolve a
 * clash by typing the passage into agreement with the incoming side. Refused while idle, so an edit
 * arriving after its session ended never lands in a doc whose text is supposed to be its latest
 * version: the client opens the page again and resends. Refused too when `epoch` is not the page's:
 * the edits were made on a copy from before a purge, and may hold the text it removed (§5.3). Refused
 * as "too-large" when it would take the doc past its limit (`editTooLarge`, §15.4): nothing of it is
 * appended, and the collab service tells its sender so (collab/room.ts). Refused as "closed" when the page's space is
 * archived or deleted (0094), read under the page lock with the space's row held, so an edit either lands before the
 * space closes (and is cut into a version by it) or not at all: the collab service closes the sender's connection, and
 * its editor comes back read only. The collab service appends
 * every client edit through this rather than calling `appendUpdates` itself; acknowledge nothing
 * before it resolves (it commits before it returns).
 */
export function appendEdit(db: Db, input: { organisationId: string; pageId: string; updates: Uint8Array[]; authorId: string; epoch: number }): Promise<EditResult> {
  return withPageLock(db, input.pageId, async (tx, state): Promise<EditResult> => {
    if (state.epoch !== input.epoch) return { ok: false, reason: "epoch" };
    if (await closedSpaceOf(tx, input.pageId)) return { ok: false, reason: "closed" };
    if (state.state === "idle") return { ok: false, reason: "idle" };
    if (await editTooLarge(tx, input.pageId, input.updates)) return { ok: false, reason: "too-large" };
    const seqs = await appendUpdates(tx, input);
    const resolvedClashIds = state.state === "clash" && seqs.length > 0 ? await resolveAgreedClashes(tx, state, input.authorId) : [];
    return { ok: true, seqs, resolvedClashIds };
  });
}
