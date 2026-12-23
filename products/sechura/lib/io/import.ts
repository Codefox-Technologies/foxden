import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { grantOn, loadAccessScope, readableBoardByKey, type AccessScope } from "@/lib/access/boards";
import { requireCapability } from "@/lib/access/capabilities";
import { loadTypeDefs, loadTypeDefsForWrite } from "@/lib/core/defs";
import { DomainError, isDomainError, notFound } from "@/lib/core/errors";
import { fieldType } from "@/lib/core/fields/registry";
import { createRecord, type CommandContext, type RecordInput } from "@/lib/core/records/commands";
import { edgeRank, lockBoardOrder, neighbourRank } from "@/lib/core/records/order";
import { rankBetween, rankBlockStart } from "@/lib/core/records/rank";
import { ident, normColumnOf } from "@/lib/core/ddl/manager";
import type { BoardRow, Id, ObjectTypeDef } from "@/lib/core/types";
import { isUuid, newId } from "@/lib/ids";
import { actingAs } from "@/lib/jobs/acting";
import { enqueueJob } from "@/lib/jobs/service";
import { batchRow, inBatch, one, rows, withCommandTx, type Tx } from "@/lib/db/tx";
import { parseCell, type CellResolver } from "./cells";
import { unguard } from "./csv";
import { suggestMapping, validateMapping, type ImportMapping } from "./mapping";
import { cellResolver } from "./resolver";
import { readUpload, type Cell, type SheetFormat } from "./sheet";

/**
 * A batch locks its import_job row first, then resumes at the committed next_row, so a retry or a second
 * runner can never write a row twice; an upload retried with the same idempotency key returns the same import.
 * The rows go to the top of the board in the file's order, each after the row the import wrote before it
 * (importPlace). Writes are `createRecord` and reads are `listRecords` with the importer's own actor, never
 * record storage directly. An import, or a board, the actor can't see is `not_found`.
 */
export const BATCH = 200;
export const MAX_REPORTED_ERRORS = 500;
/**
 * A write transaction's xid holds live delivery back for the whole database, and a batch holds the type's next
 * number, so no import transaction may run long: the dry run is one rolled-back transaction PER BATCH, and a
 * batch ends early once it has run BATCH_BUDGET_MS, after at least one row.
 */
export const BATCH_BUDGET_MS = 1_000;
export const BATCH_STATEMENT_TIMEOUT_MS = 30_000;

export interface RowError { row: number; column: string | null; message: string }
export interface ImportView {
  id: Id;
  boardId: Id;
  fileName: string;
  format: "csv" | "xlsx";
  status: "uploaded" | "ready" | "running" | "done" | "failed";
  headers: string[];
  rowCount: number;
  mapping: ImportMapping | null;
  suggestedMapping: ImportMapping;
  dryRun: { valid: number; invalid: number; errors: RowError[] } | null;
  processed: number;
  created: number;
  failed: number;
  /** Rows that failed in the run (first MAX_REPORTED_ERRORS). */
  errors: RowError[];
  failure: string | null;
}

// Dates survive jsonb as {"$d": iso}.
type StoredCell = string | number | boolean | null | { $d: string };
const toStored = (c: Cell): StoredCell => (c instanceof Date ? { $d: c.toISOString() } : c);
const fromStored = (c: StoredCell): Cell => (c !== null && typeof c === "object" ? new Date(c.$d) : c);

function writableBoard(scope: AccessScope, keyOrId: string): BoardRow {
  const b = readableBoardByKey(scope, keyOrId) ?? (scope.grants.has(keyOrId) ? scope.boards.get(keyOrId) : undefined);
  if (!b) throw notFound("board");
  if (b.archivedAt) throw new DomainError("validation", "That board is archived.");
  if (!grantOn(scope, b.id).preset) throw new DomainError("forbidden", "You can't add records to that board.");
  return b;
}

interface JobRow {
  id: Id; workspace_id: Id; board_id: Id; requested_by: Id; file_name: string; format: "csv" | "xlsx";
  headers: string[]; row_count: number; mapping: ImportMapping | null; dry_run: ImportView["dryRun"];
  status: ImportView["status"]; next_row: number; created_count: number; failed_count: number; failure: string | null;
}

/** The job, only for the person who started it (anyone else: not_found). */
async function loadJob(tx: Tx, actor: Actor, id: Id, lock = false): Promise<JobRow> {
  if (!isUuid(id)) throw notFound("import");
  const job = await one<JobRow>(tx, sql`
    SELECT * FROM import_job
    WHERE id = ${id}::uuid AND workspace_id = ${actor.principal.workspaceId} AND requested_by = ${actor.principal.id}
    ${lock ? sql`FOR UPDATE` : sql``}`);
  if (!job) throw notFound("import");
  return job;
}

async function viewOf(tx: Tx, job: JobRow, defs: ObjectTypeDef): Promise<ImportView> {
  const errs = await rows<{ line: number; error: Array<{ column: string | null; message: string }> }>(tx, sql`
    SELECT line, error FROM import_row WHERE import_id = ${job.id} AND error IS NOT NULL ORDER BY idx LIMIT ${MAX_REPORTED_ERRORS}`);
  return {
    id: job.id, boardId: job.board_id, fileName: job.file_name, format: job.format, status: job.status,
    headers: job.headers, rowCount: job.row_count, mapping: job.mapping,
    suggestedMapping: suggestMapping(defs, job.headers), dryRun: job.dry_run,
    processed: job.next_row, created: job.created_count, failed: job.failed_count,
    errors: errs.flatMap((e) => e.error.map((x) => ({ row: e.line, ...x }))).slice(0, MAX_REPORTED_ERRORS),
    failure: job.failure,
  };
}

function visibleDefs(defs: ObjectTypeDef, scope: AccessScope): ObjectTypeDef {
  return { ...defs, fields: defs.fields.filter((f) => !scope.rules.hidden.has(f.id)) };
}

async function boardDefs(tx: Tx, actor: Actor, boardId: Id): Promise<ObjectTypeDef> {
  const b = await one<{ object_type_id: Id }>(tx, sql`SELECT object_type_id FROM board WHERE id = ${boardId}`);
  return visibleDefs(await loadTypeDefs(tx, b!.object_type_id), await loadAccessScope(tx, actor));
}

export async function uploadImport(actor: Actor, input: { board: string; fileName: string; bytes: Uint8Array; idempotencyKey?: string }): Promise<ImportView> {
  requireCapability(actor, "records.write");
  // Parse first: no transaction is open while an untrusted file is read.
  const { format, sheet } = await readUpload(input.fileName, input.bytes);
  const fileName = input.fileName.replace(/[\0-\x1f]/g, "").slice(0, 255) || "import";
  return withCommandTx(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    const board = writableBoard(scope, input.board);
    const defs = visibleDefs(await loadTypeDefs(tx, board.objectTypeId), scope);
    const id = newId();
    // A retried upload (same key) returns the first one; a concurrent twin waits on the unique index, then finds it.
    const inserted = await one<{ id: Id }>(tx, sql`
      INSERT INTO import_job (id, workspace_id, board_id, requested_by, idempotency_key, file_name, format, headers, row_count)
      VALUES (${id}, ${actor.principal.workspaceId}, ${board.id}, ${actor.principal.id}, ${input.idempotencyKey ?? null},
              ${fileName}, ${format}, ${JSON.stringify(sheet.headers)}::jsonb, ${sheet.rows.length})
      ON CONFLICT (requested_by, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
      RETURNING id`);
    if (!inserted) {
      const prior = await one<{ id: Id }>(tx, sql`
        SELECT id FROM import_job WHERE requested_by = ${actor.principal.id} AND idempotency_key = ${input.idempotencyKey!}`);
      return viewOf(tx, await loadJob(tx, actor, prior!.id), defs);
    }
    for (let i = 0; i < sheet.rows.length; i += 1000) {
      const chunk = sheet.rows.slice(i, i + 1000);
      await tx.execute(sql`
        INSERT INTO import_row (import_id, idx, line, cells) VALUES
        ${sql.join(chunk.map((r, j) => sql`(${id}, ${i + j}, ${sheet.lines[i + j]!}, ${JSON.stringify(r.map(toStored))}::jsonb)`), sql`, `)}`);
    }
    return viewOf(tx, await loadJob(tx, actor, id), defs);
  });
}

export async function getImport(actor: Actor, id: Id): Promise<ImportView> {
  return withCommandTx(async (tx) => {
    const job = await loadJob(tx, actor, id);
    return viewOf(tx, job, await boardDefs(tx, actor, job.board_id));
  });
}

type RowOutcome = { ok: true; recordId: Id } | { ok: false; errors: Array<{ column: string | null; message: string }> };

/** One sheet row → `createRecord`, inside a savepoint so a failed row never spoils its batch. */
async function importRow(
  ctx: CommandContext, defs: ObjectTypeDef, board: BoardRow, mapping: ImportMapping, headers: string[], cells: Cell[], resolver: CellResolver, format: SheetFormat,
  place?: RecordInput["place"],
  checkUnique?: (tx: Tx, id: Id) => Promise<void>,
): Promise<RowOutcome> {
  let title = "";
  let titleHeader: string | null = null;
  const values: Record<string, unknown> = {};
  const errors: Array<{ column: string | null; message: string }> = [];
  const headerOf = new Map<string, string>();
  for (const [i, target] of mapping.columns.entries()) {
    if (!target) continue;
    const cell = cells[i] ?? null;
    if (target === "title") {
      title = cell === null ? "" : cell instanceof Date ? cell.toISOString().slice(0, 10) : format === "csv" ? unguard(String(cell)) : String(cell);
      titleHeader = headers[i]!;
      continue;
    }
    const f = defs.fields.find((x) => x.key === target.field)!;
    headerOf.set(f.key, headers[i]!);
    const r = await parseCell(defs, f, cell, resolver, format === "csv");
    // The registry's own check too, so every bad cell in a row is reported at once
    // (createRecord would stop at the first). The command re-checks on write.
    const checked = r.ok ? fieldType(f.type).parse(r.value, f, { stages: defs.stages.get(f.id) }) : r;
    if (checked.ok) values[f.key] = r.ok ? r.value : null;
    else errors.push({ column: headers[i]!, message: checked.message });
  }
  if (errors.length) return { ok: false, errors };
  try {
    const rec = await batchRow(ctx.tx, async (sp) => {
      const row = await createRecord({ ...ctx, tx: sp }, { board: board.id, title, values, ...(place ? { place } : {}) });
      // A conflict with an earlier batch rolls back this row's other unique values too.
      await checkUnique?.(sp, row.id);
      return row;
    });
    return { ok: true, recordId: rec.id };
  } catch (e) {
    if (!isDomainError(e) || e.code === "schema_generation_changed") throw e;
    const d = e.details ?? {};
    const keys = (Array.isArray(d.fields) ? d.fields : typeof d.field === "string" ? [d.field] : []) as string[];
    const column = keys.length ? keys.map((k) => headerOf.get(k) ?? defs.fields.find((f) => f.key === k)?.name ?? k).join(", ")
      : e.message.startsWith("A record needs a title") || e.message.startsWith("Titles") ? titleHeader : null;
    return { ok: false, errors: [{ column, message: e.message }] };
  }
}

async function loadRows(tx: Tx, importId: Id, from: number, to: number): Promise<Array<{ idx: number; line: number; cells: Cell[] }>> {
  const r = await rows<{ idx: number; line: number; cells: StoredCell[] }>(tx, sql`
    SELECT idx, line, cells FROM import_row WHERE import_id = ${importId} AND idx >= ${from} AND idx < ${to} ORDER BY idx`);
  return r.map((x) => ({ idx: x.idx, line: x.line, cells: x.cells.map(fromStored) }));
}

/**
 * The board as the actor may write it now, and the type (re-checked at every step). In a batch its
 * rows go by this answer, so the type is held first: it can't change before the batch commits.
 */
async function boardNow(tx: Tx, actor: Actor, boardId: Id): Promise<{ scope: AccessScope; board: BoardRow; defs: ObjectTypeDef }> {
  const b = await one<{ object_type_id: Id }>(tx, sql`SELECT object_type_id FROM board WHERE id = ${boardId}`);
  if (b) await loadTypeDefsForWrite(tx, b.object_type_id);
  const scope = await loadAccessScope(tx, actor);
  const board = writableBoard(scope, boardId);
  return { scope, board, defs: visibleDefs(await loadTypeDefs(tx, board.objectTypeId), scope) };
}

/**
 * The key of the import's last record still on the board (the one the next row follows), or null
 * when it has none there yet.
 */
async function lastImportedRank(tx: Tx, defs: ObjectTypeDef, boardId: Id, importId: Id): Promise<string | null> {
  const r = await one<{ rank: string }>(tx, sql`
    SELECT t.rank FROM import_row r
    CROSS JOIN LATERAL (SELECT x.rank FROM ${ident(defs.tableName)} x WHERE x.id = r.record_id AND x.board_id = ${boardId} OFFSET 0) t -- one at a time, from the last row back
    WHERE r.import_id = ${importId} AND r.record_id IS NOT NULL ORDER BY r.idx DESC LIMIT 1`);
  return r?.rank ?? null;
}

type BatchTally = { valid: number; invalid: number; errors: RowError[]; taken: Array<[Id, string]>; next: number };
class DryRunBatchDone extends Error {
  constructor(readonly tally: BatchTally) { super("dry run batch"); }
}

/** The values a record holds in the type's unique fields, as their unique indexes compare them. */
async function uniqueValues(tx: Tx, defs: ObjectTypeDef, uniques: ObjectTypeDef["fields"], recordId: Id): Promise<Array<[Id, string]>> {
  const cols = uniques.map((f) => sql`${ident(fieldType(f.type).norm ? normColumnOf(f.columnName!) : f.columnName!)}::text`);
  const r = await one<Record<string, string | null>>(tx, sql`
    SELECT ${sql.join(cols.map((c, i) => sql`${c} AS ${sql.identifier(`u${i}`)}`), sql`, `)} FROM ${ident(defs.tableName)} WHERE id = ${recordId}`);
  return uniques.flatMap((f, i) => (r?.[`u${i}`] == null ? [] : [[f.id, r[`u${i}`]!] as [Id, string]]));
}

/**
 * One rolled-back transaction PER BATCH, through the code the run uses. Uniqueness within the file spans
 * batches: the values earlier rows took are carried in memory, and a later row repeating one is refused like
 * the index would refuse it.
 */
export async function dryRunImport(actor: Actor, id: Id, rawMapping: unknown, opts: { budgetMs?: number } = {}): Promise<ImportView> {
  requireCapability(actor, "records.write");
  const head = await withCommandTx(async (tx) => {
    const job = await loadJob(tx, actor, id);
    if (job.status !== "uploaded" && job.status !== "ready") throw new DomainError("validation", "This import has already started.");
    const { defs } = await boardNow(tx, actor, job.board_id);
    return { job, mapping: validateMapping(defs, job.headers, rawMapping) };
  });

  const result: NonNullable<ImportView["dryRun"]> = { valid: 0, invalid: 0, errors: [] };
  const found = new Map<string, { id: Id }>();
  const taken = new Map<Id, Set<string>>(); // unique field → values valid rows of EARLIER batches hold
  for (let from = 0; from < head.job.row_count;) {
    try {
      await withCommandTx((tx) => inBatch(tx, async () => {
        const deadline = Date.now() + (opts.budgetMs ?? BATCH_BUDGET_MS);
        const { scope, board, defs } = await boardNow(tx, actor, head.job.board_id);
        validateMapping(defs, head.job.headers, head.mapping);
        const resolver = await cellResolver(tx, actor, scope, found);
        const ctx: CommandContext = { tx, actor, cause: "import", causeRef: id };
        const uniques = defs.fields.filter((f) => f.isUnique && f.columnName && !f.archivedAt);
        // At the board's end, one after another: read once, as nobody else adds to its order meanwhile.
        await lockBoardOrder(tx, board.id);
        let rank = await edgeRank(tx, defs, board.id, "bottom");
        const tally: BatchTally = { valid: 0, invalid: 0, errors: [], taken: [], next: from };
        for (const r of await loadRows(tx, id, from, from + BATCH)) {
          if (tally.next > from && Date.now() > deadline) break; // the rest go in the next batch
          rank = rankBetween(rank, null);
          const res = await importRow(ctx, defs, board, head.mapping, head.job.headers, r.cells, resolver, head.job.format, { rank }, async (sp, recordId) => {
            if (!uniques.length) return;
            const vals = await uniqueValues(sp, defs, uniques, recordId);
            const clash = vals.find(([fid, v]) => taken.get(fid)?.has(v));
            if (clash) {
              const f = uniques.find((u) => u.id === clash[0])!;
              throw new DomainError("validation", `That ${f.name} is already in use.`, { field: f.key });
            }
            tally.taken.push(...vals);
          });
          if (res.ok) tally.valid++;
          else {
            tally.invalid++;
            for (const e of res.errors) tally.errors.push({ row: r.line, ...e });
          }
          tally.next = r.idx + 1;
        }
        if (tally.next === from) tally.next = head.job.row_count; // no rows left to read
        throw new DryRunBatchDone(tally); // roll this batch back
      }), { statementTimeoutMs: BATCH_STATEMENT_TIMEOUT_MS });
      throw new Error("unreachable: a dry-run batch must roll back");
    } catch (e) {
      if (!(e instanceof DryRunBatchDone)) throw e;
      result.valid += e.tally.valid;
      result.invalid += e.tally.invalid;
      for (const x of e.tally.errors) if (result.errors.length < MAX_REPORTED_ERRORS) result.errors.push(x);
      for (const [fid, v] of e.tally.taken) (taken.get(fid) ?? taken.set(fid, new Set()).get(fid)!).add(v);
      from = e.tally.next;
    }
  }

  return withCommandTx(async (tx) => {
    const job = await loadJob(tx, actor, id, true);
    if (job.status !== "uploaded" && job.status !== "ready") throw new DomainError("validation", "This import has already started.");
    await tx.execute(sql`
      UPDATE import_job SET mapping = ${JSON.stringify(head.mapping)}::jsonb, dry_run = ${JSON.stringify(result)}::jsonb,
        status = 'ready', updated_at = now()
      WHERE id = ${id}`);
    return viewOf(tx, await loadJob(tx, actor, id), await boardDefs(tx, actor, job.board_id));
  });
}

async function failJob(tx: Tx, id: Id, message: string): Promise<void> {
  await tx.execute(sql`UPDATE import_job SET status = 'failed', failure = ${message}, updated_at = now(), finished_at = now() WHERE id = ${id}`);
}

/**
 * Locks the job row first (lock order: import_job → the record commands' own locks), so concurrent runners
 * serialise and the second resumes at the first one's committed next_row.
 */
export async function runImportBatch(actor: Actor, id: Id, opts: { batch?: number; budgetMs?: number; found?: Map<string, { id: Id }> } = {}): Promise<ImportView> {
  return withCommandTx((tx) => inBatch(tx, async () => {
    let job = await loadJob(tx, actor, id, true);
    if (job.status === "ready") {
      await tx.execute(sql`UPDATE import_job SET status = 'running', updated_at = now() WHERE id = ${id}`);
      job = { ...job, status: "running" };
    }
    if (job.status !== "running") return viewOf(tx, job, await boardDefs(tx, actor, job.board_id));

    let ctxBoard: Awaited<ReturnType<typeof boardNow>>;
    let mapping: ImportMapping;
    try {
      ctxBoard = await boardNow(tx, actor, job.board_id);
      requireCapability(actor, "records.write");
      mapping = validateMapping(ctxBoard.defs, job.headers, job.mapping); // fields may have changed since the dry run
    } catch (e) {
      if (!isDomainError(e)) throw e;
      await failJob(tx, id, e.code === "not_found" ? "You can no longer see that board." : e.message);
      return viewOf(tx, await loadJob(tx, actor, id), await boardDefs(tx, actor, job.board_id));
    }
    const { scope, board, defs } = ctxBoard;
    const resolver = await cellResolver(tx, actor, scope, opts.found);
    const ctx: CommandContext = { tx, actor, cause: "import", causeRef: id };
    const deadline = Date.now() + (opts.budgetMs ?? BATCH_BUDGET_MS);
    let end = Math.min(job.next_row + (opts.batch ?? BATCH), job.row_count);
    const outcomes: Array<{ idx: number; recordId: Id | null; error: string | null }> = [];
    // Its place: just after the import's previous record, or, for its first, the start of a block before
    // the board's first record with room for the rows still to come. Read once, under the board's order
    // lock: until this batch commits, only its own rows move the last one.
    await lockBoardOrder(tx, board.id);
    let after = await lastImportedRank(tx, defs, board.id, id);
    const before = after === null ? await edgeRank(tx, defs, board.id, "top") : await neighbourRank(tx, defs, board.id, after, "after");
    for (const r of await loadRows(tx, id, job.next_row, end)) {
      if (r.idx > job.next_row && Date.now() > deadline) { end = r.idx; break; } // the rest go in the next batch
      const rank = after === null ? rankBlockStart(before, job.row_count - r.idx) : rankBetween(after, before);
      const res = await importRow(ctx, defs, board, mapping, job.headers, r.cells, resolver, job.format, { rank });
      if (res.ok) after = rank;
      outcomes.push({ idx: r.idx, recordId: res.ok ? res.recordId : null, error: res.ok ? null : JSON.stringify(res.errors) });
    }
    if (outcomes.length) await tx.execute(sql`
      UPDATE import_row r SET record_id = COALESCE(v.record_id, r.record_id), error = v.error
      FROM (VALUES ${sql.join(outcomes.map((o) => sql`(${o.idx}::int, ${o.recordId}::uuid, ${o.error}::jsonb)`), sql`, `)}) v(idx, record_id, error)
      WHERE r.import_id = ${id} AND r.idx = v.idx`);
    const created = outcomes.filter((o) => o.recordId).length;
    const done = end >= job.row_count;
    await tx.execute(sql`
      UPDATE import_job SET next_row = ${end}, created_count = created_count + ${created}, failed_count = failed_count + ${outcomes.length - created},
        status = ${done ? "done" : "running"}, updated_at = now(), finished_at = ${done ? sql`now()` : sql`NULL`}
      WHERE id = ${id}`);
    return viewOf(tx, await loadJob(tx, actor, id), defs);
  }), { statementTimeoutMs: BATCH_STATEMENT_TIMEOUT_MS });
}

/**
 * Safe to run again after an interruption (it picks up at the last committed batch) and concurrently (batches
 * serialise on the job row).
 */
export async function runImport(actor: Actor | (() => Promise<Actor>), id: Id, opts: { batch?: number; budgetMs?: number } = {}): Promise<ImportView> {
  const found = new Map<string, { id: Id }>();
  for (;;) {
    const v = await runImportBatch(typeof actor === "function" ? await actor() : actor, id, { ...opts, found });
    if (v.status === "uploaded") throw new DomainError("validation", "Run a dry run before starting the import.");
    if (v.status !== "running") return v;
  }
}

/**
 * The job is enqueued in the same transaction, and the worker writes the rows as the requester, with their
 * access when it runs. Safe to repeat: one job per import.
 */
export async function startImport(actor: Actor, id: Id): Promise<ImportView> {
  requireCapability(actor, "records.write");
  return withCommandTx(async (tx) => {
    const job = await loadJob(tx, actor, id, true);
    if (job.status === "uploaded") throw new DomainError("validation", "Run a dry run before starting the import.");
    if (job.status === "ready") {
      await tx.execute(sql`UPDATE import_job SET status = 'running', updated_at = now() WHERE id = ${id}`);
    }
    if (job.status === "ready" || job.status === "running") {
      await enqueueJob(tx, "import.run", { importId: id, acting: actingAs(actor) }, { idempotencyKey: `import.run:${id}` });
    }
    return viewOf(tx, await loadJob(tx, actor, id), await boardDefs(tx, actor, job.board_id));
  });
}
