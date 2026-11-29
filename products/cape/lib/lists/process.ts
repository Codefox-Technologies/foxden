import { hostname } from "node:os";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { leadNumbers, leads, listRowsRejected, lists } from "@/lib/db/schema/lists";
import { newId } from "@/lib/ids";
import { readTable, parseFailure, type TableRow } from "./parse";
import { headerNames, mapRow } from "./rows";
import { scrubContext, scrubRows, type ScrubbedRow, type ScrubList } from "./scrub";
import { LIST_MAX_ROWS, type ListMapping } from "./types";
import { logSafe } from "@/lib/log-safe";
import { notify } from "@/lib/notifications/notify";

/**
 * Plan 03 P6: the worker's side of a list — everything that reads the file runs here, beside the engine's tick, never
 * in the request that uploaded it (`lib/engine/main.ts`). One pass:
 *
 *  1. **Stale holds.** A list left `processing` by a worker that died (no heartbeat for `STALE_SECONDS`) is started
 *     again from scratch: its partial leads and rejected rows are removed (it was never dialable) and it is `queued`.
 *     Customers it had recorded stay in the ledger (append-only) and are found again, never recorded twice.
 *  2. **Read the header** of one `uploaded` list: the header row (the first row that isn't blank), up to five rows
 *     under it, and how many rows there are — then it is `mapping`, for the admin. A file that can't be read, has no
 *     rows, or has more than `LIST_MAX_ROWS` is `failed` with the reason in words.
 *  3. **Check one `queued` list**, `BATCH` rows at a time, each batch one transaction: map, scrub (`scrub.ts`), then
 *     write the kept rows as leads with their numbers and the rest as rejected rows, and the counts. It becomes
 *     `ready` — dialable — only when the last row is written. A stop between batches puts it back to `queued`.
 *
 * A list that fails, or becomes ready, tells the admin who uploaded it in the bell, in the same transaction (0093).
 */
export const BATCH = 500;
export const STALE_SECONDS = 120;
const SAMPLE_ROWS = 5;

export type ListPassOptions = { storageDir: string; stopped?: () => boolean; workerId?: string };

export async function processLists(opts: ListPassOptions): Promise<{ sniffed: string | null; processed: string | null }> {
  const workerId = opts.workerId ?? `${hostname()}:${process.pid}:lists`;
  await reapStale();
  const sniffed = await sniffOne(opts);
  if (opts.stopped?.()) return { sniffed, processed: null };
  const processed = await processOne(opts, workerId);
  return { sniffed, processed };
}

const fileOf = (storageDir: string, key: string) => path.resolve(storageDir, key);

async function reapStale(): Promise<void> {
  const stale = await db.select({ id: lists.id }).from(lists).where(and(eq(lists.state, "processing"),
    sql`${lists.workerAt} < clock_timestamp() - ${STALE_SECONDS} * interval '1 second'`));
  for (const l of stale) await requeue(l.id, "processing");
}
/** Back to `queued`, its partial work gone (it was never dialable): a stale hold, or a worker stopping mid-list. */
async function requeue(listId: string, from: "processing"): Promise<void> {
  await db.transaction(async tx => {
    const [l] = await tx.select({ state: lists.state }).from(lists).where(eq(lists.id, listId)).for("update");
    if (l?.state !== from) return;
    await tx.execute(sql`DELETE FROM lead_numbers WHERE lead_id IN (SELECT id FROM leads WHERE list_id = ${listId})`);
    await tx.delete(leads).where(eq(leads.listId, listId));
    await tx.delete(listRowsRejected).where(eq(listRowsRejected.listId, listId));
    await tx.update(lists).set({ state: "queued", workerId: null, workerAt: null, rowsDone: 0, rowsAccepted: 0, rowsRejected: 0, customersRecorded: 0,
      updatedAt: sql`clock_timestamp()` }).where(eq(lists.id, listId));
  });
}

/** Claims the oldest list in `state`, for this pass. */
async function claim(state: "uploaded" | "queued", workerId: string) {
  const [row] = await db.execute<{ id: string }>(sql`UPDATE lists SET ${state === "queued" ? sql`state = 'processing', ` : sql``}worker_id = ${workerId},
      worker_at = clock_timestamp(), updated_at = clock_timestamp()
    WHERE id = (SELECT id FROM lists WHERE state = ${state} AND (${state} = 'queued' OR worker_at IS NULL
      OR worker_at < clock_timestamp() - ${STALE_SECONDS} * interval '1 second') ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
    RETURNING id`);
  if (!row) return null;
  const [l] = await db.select().from(lists).where(eq(lists.id, row.id));
  return l ?? null;
}

async function sniffOne(opts: ListPassOptions): Promise<string | null> {
  const list = await claim("uploaded", opts.workerId ?? `${hostname()}:${process.pid}:lists`);
  if (!list) return null;
  let headers: string[] | null = null;
  const sample: string[][] = [];
  let count = 0;
  let failure: string | null = null;
  try {
    for await (const r of readTable(fileOf(opts.storageDir, list.storageKey), list.fileFormat as "csv" | "tsv" | "xlsx")) {
      if (!headers) { headers = headerNames(r.cells); continue; }
      count++;
      if (sample.length < SAMPLE_ROWS) sample.push(r.cells.map(c => c.slice(0, 200)));
      if (count > LIST_MAX_ROWS) break;
    }
    if (!headers) failure = "The file has no rows.";
    else if (!count) failure = "The file has a header row and nothing under it.";
    else if (count > LIST_MAX_ROWS) failure = `The file has more than ${LIST_MAX_ROWS.toLocaleString("en-GB")} rows. Split it and upload each part.`;
  } catch (error) { failure = parseFailure(error); }
  await db.transaction(async tx => {
    const [done] = await tx.update(lists).set(failure ? { state: "failed", error: failure, headers, workerId: null, workerAt: null, updatedAt: sql`clock_timestamp()` }
      : { state: "mapping", headers, sample, rowsTotal: count, workerId: null, workerAt: null, updatedAt: sql`clock_timestamp()` })
      .where(and(eq(lists.id, list.id), eq(lists.state, "uploaded"))).returning({ id: lists.id });
    if (done && failure) await notify(tx, { kind: "list_failed", to: list.createdBy, subject: list.id, title: list.name, detail: failure });
  });
  return list.id;
}

async function processOne(opts: ListPassOptions, workerId: string): Promise<string | null> {
  const list = await claim("queued", workerId);
  if (!list) return null;
  const scrubList: ScrubList = { id: list.id, name: list.name, tenantId: list.tenantId, clientId: list.clientId!, purpose: list.purpose as ScrubList["purpose"],
    salesBasis: list.salesBasis as ScrubList["salesBasis"], dedupe: list.dedupe as ScrubList["dedupe"], importCustomers: list.importCustomers,
    recordedBy: list.mappedBy! };
  const ctx = await db.transaction(tx => scrubContext(tx, scrubList));
  const mapping = list.mapping as ListMapping;
  let headers: string[] | null = null;
  let batch: TableRow[] = [];
  const totals = { done: 0, accepted: 0, rejected: 0, customers: 0 };
  const flush = async () => {
    if (!batch.length) return;
    const rows = batch; batch = [];
    const ok = await db.transaction(async tx => {
      const [held] = await tx.select({ state: lists.state, workerId: lists.workerId }).from(lists).where(eq(lists.id, list.id)).for("update");
      if (held?.state !== "processing" || held.workerId !== workerId) return false;
      const scrubbed = await scrubRows(tx, ctx, rows.map(r => mapRow(r, mapping, headers!, ctx.homeCountry)));
      await writeBatch(tx, scrubList, scrubbed);
      totals.done += rows.length;
      for (const s of scrubbed) { if (s.accepted) totals.accepted++; else totals.rejected++; totals.customers += s.customersRecorded; }
      await tx.update(lists).set({ rowsDone: totals.done, rowsAccepted: totals.accepted, rowsRejected: totals.rejected, customersRecorded: totals.customers,
        workerAt: sql`clock_timestamp()`, updatedAt: sql`clock_timestamp()` }).where(eq(lists.id, list.id));
      return true;
    });
    if (!ok) throw new Lost();
  };
  try {
    for await (const r of readTable(fileOf(opts.storageDir, list.storageKey), list.fileFormat as "csv" | "tsv" | "xlsx")) {
      if (!headers) { headers = headerNames(r.cells); continue; }
      batch.push(r);
      if (batch.length >= BATCH) {
        await flush();
        if (opts.stopped?.()) { await requeue(list.id, "processing"); return list.id; }
      }
    }
    await flush();
    await db.transaction(async tx => {
      const [done] = await tx.update(lists).set({ state: "ready", readyAt: sql`clock_timestamp()`, rowsTotal: totals.done, workerId: null, workerAt: null,
        updatedAt: sql`clock_timestamp()` }).where(and(eq(lists.id, list.id), eq(lists.state, "processing"), eq(lists.workerId, workerId))).returning({ id: lists.id });
      if (done) await notify(tx, { kind: "list_ready", to: list.createdBy, subject: list.id, title: list.name });
    });
  } catch (error) {
    if (error instanceof Lost) return list.id;
    console.error(`Cape list ${list.id} failed: ${logSafe(error, { stack: true })}`);
    // Partial rows go; the customers it recorded stay (the ledger is append-only, and each is true of its row).
    await db.transaction(async tx => {
      await tx.execute(sql`DELETE FROM lead_numbers WHERE lead_id IN (SELECT id FROM leads WHERE list_id = ${list.id})`);
      await tx.delete(leads).where(eq(leads.listId, list.id));
      await tx.delete(listRowsRejected).where(eq(listRowsRejected.listId, list.id));
      const said = parseFailure(error);
      const [done] = await tx.update(lists).set({ state: "failed", error: said, workerId: null, workerAt: null, rowsDone: 0, rowsAccepted: 0, rowsRejected: 0,
        updatedAt: sql`clock_timestamp()` }).where(and(eq(lists.id, list.id), eq(lists.state, "processing"))).returning({ id: lists.id });
      if (done) await notify(tx, { kind: "list_failed", to: list.createdBy, subject: list.id, title: list.name, detail: said });
    });
  }
  return list.id;
}
/** Another worker took the list back (a stale hold): this pass stops writing. */
class Lost extends Error {}

async function writeBatch(tx: Tx, list: ScrubList, rows: ScrubbedRow[]): Promise<void> {
  const leadRows: (typeof leads.$inferInsert)[] = [], numberRows: (typeof leadNumbers.$inferInsert)[] = [], rejected: (typeof listRowsRejected.$inferInsert)[] = [];
  for (const s of rows) {
    if (!s.accepted) {
      rejected.push({ listId: list.id, rowNumber: s.row.row, reason: s.reason!, detail: s.detail?.slice(0, 1000) ?? null, cells: s.row.cells.map(c => c.slice(0, 2000)) });
      continue;
    }
    const id = newId("led");
    const warnings = [...s.row.warnings, ...s.numbers.filter(n => !n.active).map(n => `${n.label ?? `Phone ${n.position}`} (${n.dialled?.display ?? `“${n.raw}”`}): ${n.words}`)];
    leadRows.push({ id, tenantId: list.tenantId, clientId: list.clientId, listId: list.id, rowNumber: s.row.row, name: s.row.name!, company: s.row.company,
      email: s.row.email, reference: s.row.reference, fields: s.row.fields, warnings, customerRecordId: s.customerRecordId });
    for (const n of s.numbers) if (n.dialled) numberRows.push({ id: newId("lnm"), leadId: id, tenantId: list.tenantId, clientId: list.clientId,
      e164: n.dialled.e164, kind: n.dialled.kind, position: n.position, label: n.label?.slice(0, 80) ?? null, raw: n.raw.slice(0, 80), active: n.active,
      inactiveReason: n.active ? null : n.reason, zone: n.zone, zoneSource: n.zoneSource });
  }
  if (leadRows.length) await tx.insert(leads).values(leadRows);
  if (numberRows.length) await tx.insert(leadNumbers).values(numberRows);
  if (rejected.length) await tx.insert(listRowsRejected).values(rejected);
}
