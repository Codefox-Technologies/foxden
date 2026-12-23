/**
 * The collab service has checked the token before it calls any of these, so none of them decides access.
 * Each runs in one transaction under the page lock.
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

/** An outside write to an idle page makes versions only, so opening carries them into the live doc. */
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
 * `stayLive` cuts the version but keeps the page live, since it is still on someone's screen. A session in
 * an archived or deleted space is left live and uncut, never an error: no version is made in a closed
 * space, and its text waits for a restore.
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
 * The caller holds the page lock of every id in `locked`, taken before the space's row, then that row `FOR
 * UPDATE`. False, having changed nothing, when a page outside `locked` is live: start again with it locked
 * too. `fallbackAuthor` signs a version whose log names nobody.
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
 * Refused while idle, so an edit arriving after its session ended never lands in a doc whose text is its
 * latest version. Refused when `epoch` is not the page's: it may hold purged text. "closed" is read under
 * the page lock with the space's row held, so an edit lands before the space closes or not at all. The
 * collab service must append through this, never `appendUpdates`, and acknowledge nothing before it
 * resolves.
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
