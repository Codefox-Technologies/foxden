/**
 * The doc log: the only writer of `doc_updates` and of `doc_state`'s log columns (`last_seq`, `snapshot`,
 * `snapshot_seq`).
 * - One writer per page: every write runs inside `withPageLock` (`SELECT ... FOR UPDATE` on `doc_state`).
 * - The page lock is the first lock a transaction takes, before versions, links, clashes or the outbox.
 * Several pages are locked in ascending page id. Anything else can deadlock.
 * - Nothing is acknowledged before commit. The NOTIFY travels with the commit.
 * - Seqs are dense per page, allocated under the lock; compaction never renumbers.
 * - `loadDoc` reads the snapshot and the updates after it in one repeatable-read transaction, so a
 * compaction between the two cannot drop updates. `readUpdatesAfter` answers `null` once compaction has
 * passed the caller's seq: load again.
 * - Idle, live and clash are the callers' to change, under the same lock, and access is the callers' to
 * have decided.
 * - A purge is the one rewrite (`rewriteLog`): it bumps `epoch`, and a client whose copy is from an older
 * epoch must discard it, since it may hold the purged text.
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
 * The one way every writer serialises. Given a transaction, it runs in a savepoint of it: for a page made
 * in that transaction, only the space's tree lock may be taken before it.
 */
export async function withPageLock<T>(db: DbOrTx, pageId: string, fn: (tx: Tx, state: DocState) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx, await lockPage(tx, pageId)));
}

/** In ascending page id, each row made on first use. Take it before any other lock. */
export async function lockPages(tx: Tx, pageIds: string[]): Promise<DocState[]> {
  const states: DocState[] = [];
  for (const id of [...new Set(pageIds)].sort()) states.push(await lockPage(tx, id));
  return states;
}

/** Acknowledge nothing until the caller's transaction commits. */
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

/** `null` when compaction has folded part of that range into the snapshot: call `loadDoc` instead. */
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
 * Folds with Yjs garbage collection on, so text deleted during the session is gone from the stored bytes,
 * which a purge relies on. The merge runs outside the lock, and the write is skipped if another compaction
 * or a purge moved the snapshot first. Returns how many updates it folded.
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
 * In the caller's transaction, which already holds the page lock. `snapshot` must be encoded from a doc
 * with garbage collection on. Announced on `DOC_CHANNEL` at commit: a listener finds `readUpdatesAfter`
 * null, loads again and sees the new epoch.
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
