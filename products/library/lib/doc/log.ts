/**
 * The doc log: where a live doc's Yjs updates are written, read and compacted (design §6.2, §6.5,
 * §6.6). The collab service calls it for every edit a browser sends; the write path calls it for
 * every write that does not come from the editor (MCP, import, sync, restore, an accepted proposal).
 * Nothing else writes `doc_updates`, or `doc_state`'s log columns (`last_seq`, `snapshot`,
 * `snapshot_seq`).
 *
 * The contract:
 *
 * - **One writer per page.** Every write to a page, from any source, runs inside `withPageLock`,
 *   which holds the page's `doc_state` row lock (`SELECT ... FOR UPDATE`) for one transaction.
 *   `appendUpdates` takes the same lock, so a caller already in a transaction of its own is
 *   serialised too; taking it again inside `withPageLock` costs nothing.
 * - **Lock order.** The page lock is the first lock a transaction takes, before any row of versions,
 *   links, clashes or the outbox. A transaction that must hold several pages (a move, a rename that
 *   rewrites links) takes them in ascending page id. Anything else can deadlock.
 * - **Nothing is acknowledged before commit.** `appendUpdates` returns its seqs inside the
 *   transaction; a client is told its edit is saved only once that transaction has committed, so a
 *   crash loses nothing anyone was told was saved. The NOTIFY travels with the commit: a rolled back
 *   append is never announced, and a listener that hears `<pageId>:<lastSeq>` can read up to it.
 * - **Seqs are dense, per page:** 1, 2, 3 ... with no gap and no repeat, allocated from
 *   `doc_state.last_seq` under the lock. Compaction folds a prefix into the snapshot and deletes it;
 *   it never renumbers.
 * - **A read is one consistent cut.** `loadDoc` reads the snapshot and the updates after it in one
 *   repeatable-read transaction, so a compaction committing between the two cannot drop updates.
 *   `readUpdatesAfter` answers `null` once compaction has passed the caller's seq: load again
 *   (applying a Yjs update twice is harmless).
 * - **No state moves here.** Idle, live and clash (§6.6) are the callers' to change, under the same
 *   lock, from the `DocState` that `withPageLock` hands them.
 * - **No access decisions here.** Callers have already decided who may open or write the page. Page
 *   ids are unique across organisations; `appendUpdates` re-checks the organisation it is given.
 * - **A purge is the one rewrite** (§5.3): `rewriteLog` replaces the snapshot and every update with
 *   one snapshot that no longer holds the purged text, takes the next seq (so every reader's
 *   `readUpdatesAfter` answers null and it loads again) and bumps `epoch`. A client whose copy is
 *   from an older epoch discards it and reloads: its copy may hold the purged text.
 */
import { and, asc, eq, gt, lte, sql } from "drizzle-orm";
import * as Y from "yjs";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { docState, docUpdates, type DocStateName } from "@/lib/db/schema";

/** The NOTIFY channel; each payload is `<pageId>:<lastSeq>` (`parseDocNotice`). */
export const DOC_CHANNEL = "library_doc";

/** The locked `doc_state` row a writer works from: everything but the snapshot's bytes. */
export interface DocState {
  pageId: string;
  organisationId: string;
  state: DocStateName;
  baseVersion: number | null;
  lastSeq: number;
  snapshotSeq: number;
  /** The purge epoch (`rewriteLog`): a writer whose doc came from another epoch must not append. */
  epoch: number;
}

export interface LoggedUpdate {
  seq: number;
  update: Uint8Array;
}

export interface LoadedDoc {
  /** A Yjs update holding everything up to `snapshotSeq`; null before the first compaction. */
  snapshot: Uint8Array | null;
  snapshotSeq: number;
  /** Every update after `snapshotSeq`, in seq order. */
  updates: LoggedUpdate[];
  /** The last seq this load includes: a listener reads after it. */
  lastSeq: number;
  state: DocStateName;
  baseVersion: number | null;
  /** Bumped by each purge (`rewriteLog`): a copy from an older epoch is discarded, never synced. */
  epoch: number;
}

const lockedColumns = {
  pageId: docState.pageId,
  organisationId: docState.organisationId,
  state: docState.state,
  baseVersion: docState.baseVersion,
  lastSeq: docState.lastSeq,
  snapshotSeq: docState.snapshotSeq,
  epoch: docState.epoch,
};

/** Locks the page's row, creating it from the page on first use (which also proves the page exists). */
async function lockPage(tx: Tx, pageId: string): Promise<DocState> {
  const select = () => tx.select(lockedColumns).from(docState).where(eq(docState.pageId, pageId)).for("update");
  let [row] = await select();
  if (!row) {
    await tx.execute(sql`
      INSERT INTO doc_state (page_id, organisation_id)
      SELECT id, organisation_id FROM pages WHERE id = ${pageId}
      ON CONFLICT (page_id) DO NOTHING`);
    [row] = await select();
  }
  if (!row) throw new Error(`doc log: no page ${pageId}`);
  return row;
}

/**
 * Runs `fn` in one transaction holding the page's lock: the one way every writer serialises. Given a
 * transaction, it runs in a savepoint of it (MCP's `save_page` makes a page and its first version in
 * one transaction: the page row is new, so its lock is uncontended, and the space's tree lock is the
 * only lock taken before it).
 */
export async function withPageLock<T>(db: DbOrTx, pageId: string, fn: (tx: Tx, state: DocState) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx, await lockPage(tx, pageId)));
}

/**
 * Locks several pages in the caller's transaction, in ascending page id (the lock order above), each
 * row made on first use as `withPageLock` makes it: for a transaction that must hold a set of pages at
 * once (a move to another space, the trash's final removal). Take it before any other lock.
 */
export async function lockPages(tx: Tx, pageIds: string[]): Promise<DocState[]> {
  const states: DocState[] = [];
  for (const id of [...new Set(pageIds)].sort()) states.push(await lockPage(tx, id));
  return states;
}

/**
 * Appends Yjs updates to the page's log under its lock, and returns their seqs. The caller's
 * transaction decides when they are real: acknowledge nothing until it commits.
 */
export async function appendUpdates(
  tx: Tx,
  input: { organisationId: string; pageId: string; updates: Uint8Array[]; authorId: string },
): Promise<number[]> {
  const { organisationId, pageId, updates, authorId } = input;
  if (updates.length === 0) return [];
  const state = await lockPage(tx, pageId);
  if (state.organisationId !== organisationId) throw new Error(`doc log: page ${pageId} is not in ${organisationId}`);

  const seqs = updates.map((_, i) => state.lastSeq + 1 + i);
  const lastSeq = seqs[seqs.length - 1]!;
  await tx.insert(docUpdates).values(
    updates.map((u, i) => ({ pageId, organisationId, seq: seqs[i]!, bytes: Buffer.from(u.buffer, u.byteOffset, u.byteLength), authorId })),
  );
  await tx.update(docState).set({ lastSeq, updatedAt: sql`now()` }).where(eq(docState.pageId, pageId));
  // Delivered when the transaction commits; never, if it rolls back.
  await tx.execute(sql`SELECT pg_notify(${DOC_CHANNEL}, ${`${pageId}:${lastSeq}`})`);
  return seqs;
}

/** The page's live doc as stored: its snapshot and the updates after it, read as one cut. */
export async function loadDoc(db: Db, pageId: string): Promise<LoadedDoc> {
  return db.transaction(
    async (tx) => {
      const [row] = await tx.select().from(docState).where(eq(docState.pageId, pageId));
      if (!row) return { snapshot: null, snapshotSeq: 0, updates: [], lastSeq: 0, state: "idle", baseVersion: null, epoch: 0 };
      const updates = await tx
        .select({ seq: docUpdates.seq, update: docUpdates.bytes })
        .from(docUpdates)
        .where(and(eq(docUpdates.pageId, pageId), gt(docUpdates.seq, row.snapshotSeq)))
        .orderBy(asc(docUpdates.seq));
      return { snapshot: row.snapshot, snapshotSeq: row.snapshotSeq, updates, lastSeq: row.lastSeq, state: row.state, baseVersion: row.baseVersion, epoch: row.epoch };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/**
 * The updates after `afterSeq`, for a process that already holds the doc up to it (the collab
 * service, woken by a NOTIFY). `null` when compaction has folded part of that range into the
 * snapshot: call `loadDoc` instead.
 */
export async function readUpdatesAfter(db: Db, pageId: string, afterSeq: number): Promise<LoggedUpdate[] | null> {
  return db.transaction(
    async (tx) => {
      const [row] = await tx.select({ snapshotSeq: docState.snapshotSeq }).from(docState).where(eq(docState.pageId, pageId));
      if (!row) return [];
      if (row.snapshotSeq > afterSeq) return null;
      return tx
        .select({ seq: docUpdates.seq, update: docUpdates.bytes })
        .from(docUpdates)
        .where(and(eq(docUpdates.pageId, pageId), gt(docUpdates.seq, afterSeq)))
        .orderBy(asc(docUpdates.seq));
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/**
 * Folds the snapshot and the updates after it into one snapshot, with Yjs garbage collection on (so
 * text deleted during the session is gone from the stored bytes, which a purge relies on: §5.3), and
 * deletes the updates it folded. The merge runs outside the lock; only the write takes it, and the
 * write is skipped if another compaction or a purge moved the snapshot first. Updates appended
 * meanwhile have higher seqs and are untouched. Returns how many updates it folded.
 */
export async function compact(db: Db, pageId: string): Promise<number> {
  const loaded = await loadDoc(db, pageId);
  if (loaded.updates.length === 0) return 0;

  const doc = new Y.Doc({ gc: true });
  Y.transact(doc, () => {
    if (loaded.snapshot) Y.applyUpdate(doc, loaded.snapshot);
    for (const { update } of loaded.updates) Y.applyUpdate(doc, update);
  });
  const snapshot = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  const upTo = loaded.updates[loaded.updates.length - 1]!.seq;

  return withPageLock(db, pageId, async (tx, state) => {
    if (state.snapshotSeq !== loaded.snapshotSeq) return 0;
    await tx
      .update(docState)
      .set({ snapshot: Buffer.from(snapshot.buffer, snapshot.byteOffset, snapshot.byteLength), snapshotSeq: upTo, updatedAt: sql`now()` })
      .where(eq(docState.pageId, pageId));
    await tx.delete(docUpdates).where(and(eq(docUpdates.pageId, pageId), lte(docUpdates.seq, upTo)));
    return loaded.updates.length;
  });
}

/**
 * A purge's rewrite (§5.3), inside the caller's transaction, which already holds the page lock:
 * `snapshot` (encoded from a doc with garbage collection on) becomes the whole log at the next seq,
 * every update is deleted, and the epoch moves on. Announced on `DOC_CHANNEL` like an append, at
 * commit: a listener finds `readUpdatesAfter` null, loads again and sees the new epoch.
 */
export async function rewriteLog(tx: Tx, pageId: string, snapshot: Uint8Array): Promise<{ lastSeq: number; epoch: number }> {
  const state = await lockPage(tx, pageId);
  const lastSeq = state.lastSeq + 1;
  await tx.delete(docUpdates).where(eq(docUpdates.pageId, pageId));
  const [row] = await tx
    .update(docState)
    .set({
      snapshot: Buffer.from(snapshot.buffer, snapshot.byteOffset, snapshot.byteLength),
      snapshotSeq: lastSeq,
      lastSeq,
      epoch: sql`${docState.epoch} + 1`,
      updatedAt: sql`now()`,
    })
    .where(eq(docState.pageId, pageId))
    .returning({ epoch: docState.epoch });
  await tx.execute(sql`SELECT pg_notify(${DOC_CHANNEL}, ${`${pageId}:${lastSeq}`})`);
  return { lastSeq, epoch: row!.epoch };
}

/** A NOTIFY payload on `DOC_CHANNEL`, or null when it is not one. */
export function parseDocNotice(payload: string): { pageId: string; lastSeq: number } | null {
  const at = payload.lastIndexOf(":");
  const lastSeq = Number(payload.slice(at + 1));
  if (at <= 0 || !Number.isSafeInteger(lastSeq) || lastSeq < 1) return null;
  return { pageId: payload.slice(0, at), lastSeq };
}
