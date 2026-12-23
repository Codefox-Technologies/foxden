/**
 * Written back only as Yjs updates appended to the log, so the collab service hears of the change by its
 * NOTIFY.
 */
import { and, asc, eq, gt, sql } from "drizzle-orm";
import * as Y from "yjs";
import { env } from "@/lib/config/env";
import type { Tx } from "@/lib/db/client";
import { applyMarkdownToYDoc } from "@/lib/doc/codec";
import { appendUpdates } from "@/lib/doc/log";
import { docState, docUpdates } from "@/lib/db/schema";

/** The most text a doc holds, `LIBRARY_MAX_DOC_MB` (2 MB unless set). A write over it is refused (`writePage`). */
export function maxDocBytes(): number {
  return Math.floor(env().LIBRARY_MAX_DOC_MB * 1024 * 1024);
}

/**
 * Measuring the doc's text on every edit is too slow, so the log's size is bounded instead. Yjs holds a
 * doc in up to 2.5 times its markdown's bytes, and up to 5 MB of edits wait for compaction, so a doc
 * within the cap stays well inside eight times it.
 */
export function maxLiveLogBytes(): number {
  return 8 * maxDocBytes();
}

/** An edit that adds no content is never refused, so a page at the limit can always be cut down. */
export async function editTooLarge(tx: Tx, pageId: string, updates: Uint8Array[]): Promise<boolean> {
  const limit = maxLiveLogBytes();
  let bytes = updates.reduce((n, u) => n + u.byteLength, 0);
  if (bytes <= limit) {
    const [row] = (await tx.execute(sql`
      SELECT coalesce(octet_length(s.snapshot), 0)
           + coalesce((SELECT sum(octet_length(u.bytes)) FROM doc_updates u WHERE u.page_id = s.page_id AND u.seq > s.snapshot_seq), 0) AS bytes
        FROM doc_state s WHERE s.page_id = ${pageId}`)) as unknown as Array<{ bytes: string | number }>;
    bytes += Number(row?.bytes ?? 0);
  }
  return bytes > limit && updates.some(addsContent);
}

/** Whether an update carries any content: an item that is not already deleted. */
function addsContent(update: Uint8Array): boolean {
  return Y.decodeUpdate(update).structs.some((s) => s instanceof Y.Item && !(s.content instanceof Y.ContentDeleted));
}

/**
 * The caller holds the page lock. Built with garbage collection on, so text deleted in the log is not in
 * the doc's bytes.
 */
export async function readLiveDoc(tx: Tx, pageId: string): Promise<Y.Doc> {
  const doc = new Y.Doc({ gc: true });
  const [row] = await tx.select({ snapshot: docState.snapshot, snapshotSeq: docState.snapshotSeq }).from(docState).where(eq(docState.pageId, pageId));
  if (!row) return doc;
  const updates = await tx
    .select({ bytes: docUpdates.bytes })
    .from(docUpdates)
    .where(and(eq(docUpdates.pageId, pageId), gt(docUpdates.seq, row.snapshotSeq)))
    .orderBy(asc(docUpdates.seq));
  Y.transact(doc, () => {
    if (row.snapshot) Y.applyUpdate(doc, row.snapshot);
    for (const u of updates) Y.applyUpdate(doc, u.bytes);
  });
  return doc;
}

/** The Yjs updates `change` makes to `doc`: none when it changes nothing. */
export function updatesFrom(doc: Y.Doc, change: () => void): Uint8Array[] {
  const updates: Uint8Array[] = [];
  const keep = (u: Uint8Array) => updates.push(u);
  doc.on("update", keep);
  try {
    change();
  } finally {
    doc.off("update", keep);
  }
  return updates;
}

/** Makes `doc` hold `md` with the smallest set of block changes, and appends that change to the log. */
export function writeLiveDoc(tx: Tx, at: { organisationId: string; pageId: string; authorId: string }, doc: Y.Doc, md: string): Promise<number[]> {
  const updates = updatesFrom(doc, () => applyMarkdownToYDoc(doc, md));
  return appendUpdates(tx, { ...at, updates });
}
