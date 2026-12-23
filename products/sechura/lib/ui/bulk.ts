import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { DomainError, isDomainError, notFound } from "@/lib/core/errors";
import { listRecordIds } from "@/lib/core/query/list";
import { BULK_LIMITS, bulkApply, type BulkOp, type RowOutcome } from "@/lib/core/records/bulk";
import { getRecord } from "@/lib/core/records/read";
import { bookingClash } from "@/lib/core/time/bookings";
import type { Id } from "@/lib/core/types";
import { isUuid, newId } from "@/lib/ids";
import { actingActor, actingAs, actingFrom } from "@/lib/jobs/acting";
import { enqueueJob } from "@/lib/jobs/service";
import { one, rows, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { context, resolveBoard, tableQuery } from "./board-data";
import { grantOn, loadAccessScope } from "@/lib/access/boards";
import { presetAllows } from "@/lib/access/decision";
import { sectionQuery } from "./sections";
import { toUiError, type UiState } from "./run";
import type { Params } from "./view-state";

/**
 * "All" is the view's own query, re-run here as this person (filter + search + access), never the rows on
 * their screen, so a count never includes a record they can't read. Up to BULK_LIMITS.inline records run at
 * once in one command transaction; past that the job worker runs batches (past BULK_LIMITS.confirm, once the
 * person has confirmed), each re-enqueued behind the automation work it caused. Each batch folds its undo
 * entry into the first, so the whole is ONE undo step. Past BULK_LIMITS.max it is refused.
 */
export type Selection = { ids: Id[] } | { all: true; group?: { key: unknown } };

export interface BulkSummary {
  changed: number; skipped: Array<{ id: Id; number: number | null; message: string }>; skippedCount: number; created: Id[];
  /** A board move, say, writes no undo entry. */
  undoable: boolean;
  /** Restored ones: as when one record is (bookings.ts). */
  bookingClash?: string;
}
export type BulkResult =
  | { status: "done"; summary: BulkSummary }
  | { status: "confirm"; count: number }
  | { status: "queued"; jobId: Id; count: number };

/**
 * Records per job batch (each its own transaction), and its time budget: no long write transactions. A person
 * adding a record of the same type waits for a batch of duplicates to end, so it is short.
 */
export const BULK_BATCH = { size: 200, budgetMs: 1_000 };
const BATCH_STATEMENT_TIMEOUT_MS = 30_000;
const MAX_REPORTED = 500;

/** One background batch per person at a time; one with no progress for this long counts as gone. */
export const ONE_BATCH_AT_A_TIME = "A batch of yours is still running. Wait for it to finish, then try again.";
const STALE_BATCH = sql`interval '15 minutes'`;

/** Refuses while the person has a background batch running. `lock` serialises two starts by the same person. */
export async function assertNoRunningBatch(tx: Tx, actor: Actor, lock = false): Promise<void> {
  if (lock) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`bulk_job:${actor.principal.id}`}, 0))`);
  const running = await one<{ id: Id }>(tx, sql`
    SELECT id FROM bulk_job WHERE requested_by = ${actor.principal.id} AND status = 'running' AND updated_at > now() - ${STALE_BATCH} LIMIT 1`);
  if (running) throw new DomainError("rate_limited", ONE_BATCH_AT_A_TIME);
}

/**
 * The limits count records written, sub-items included, not records selected. One transaction matches a
 * paste's inline rows (BULK_LIMITS.confirm); a whole background batch, the cap.
 */
export const copyBudget = (op: BulkOp, used = 0) =>
  op.kind === "duplicate" ? { left: Math.max(0, Math.min(BULK_LIMITS.confirm, BULK_LIMITS.max - used)) } : undefined;

const wroteUndo = async (tx: Tx, actor: Actor) =>
  !!(await one<{ id: string }>(tx, sql`SELECT id::text FROM undo_entry WHERE principal_id = ${actor.principal.id} AND txid = pg_current_xact_id()`));

export async function resolveSelection(tx: Tx, actor: Actor, boardKey: string, params: Params, sel: Selection): Promise<{ boardId: Id; ids: Id[]; total: number }> {
  const { board, defs, view, state, notice } = await context(tx, actor, boardKey, params);
  // "All" is the view the person chose it in, as they saw it: a tab gone since, or a state that no longer fits,
  // is refused, never widened.
  const wanted = Array.isArray(params.view) ? params.view[0] : params.view;
  if (!("ids" in sel) && ((wanted && wanted !== view.key) || notice))
    throw new DomainError("validation", "That view changed since you selected. Reload the board and select again.");
  if ("ids" in sel) {
    const ids = [...new Set(sel.ids)];
    if (!ids.every(isUuid)) throw new DomainError("validation", "That selection wasn't understood.");
    return { boardId: board.id, ids, total: ids.length };
  }
  if (view.kind !== "table") throw new DomainError("validation", "Select records from a table view.");
  let q = tableQuery(board, state);
  if (sel.group) {
    if (!state.groupBy) throw new DomainError("validation", "That view isn't grouped.");
    const key = sel.group.key;
    if (key !== null && !["string", "number", "boolean"].includes(typeof key)) throw new DomainError("validation", "That isn't a group of this view.");
    q = sectionQuery(board, defs, state, key);
  }
  const { ids, total } = await listRecordIds(tx, actor, q, BULK_LIMITS.max + 1);
  return { boardId: board.id, ids, total };
}

/** Refusals for the person: their own ids, a number only for a record they can read, never why a hidden one failed. */
async function summarise(tx: Tx, actor: Actor, outcomes: RowOutcome[], undoable = false): Promise<BulkSummary> {
  const skipped: BulkSummary["skipped"] = [];
  for (const o of outcomes) {
    if (o.ok || skipped.length >= MAX_REPORTED) continue;
    let number: number | null = null;
    if (o.code !== "not_found") {
      try { number = (await getRecord(tx, actor, o.id)).record.number; } catch (e) { if (!isDomainError(e)) throw e; }
    }
    skipped.push({ id: o.id, number, message: number === null ? "Not changed: it doesn't exist or you can't see it." : o.message });
  }
  return {
    changed: outcomes.filter((o) => o.ok).length, skipped, skippedCount: outcomes.filter((o) => !o.ok).length,
    created: outcomes.flatMap((o) => (o.ok && o.newId ? [o.newId] : [])), undoable,
  };
}

const labelOf = (op: BulkOp, n: number) => {
  const what = n === 1 ? "1 record" : `${n.toLocaleString("en-GB")} records`;
  switch (op.kind) {
    case "archive": return `Archive ${what}`;
    case "restore": return `Restore ${what}`;
    case "client": return op.shown ? `Show ${what} to the client` : `Hide ${what} from the client`;
    case "duplicate": return `Duplicate ${what}`;
    case "move_board": return `Move ${what}`;
    default: return `Change ${what}`;
  }
};

export async function runBulk(actor: Actor, input: { board: string; params: Params; selection: Selection; op: BulkOp; confirmed?: boolean }): Promise<UiState<BulkResult>> {
  try {
    if (actor.channel !== "ui") throw new DomainError("forbidden", "That can only be done from the app.");
    const sel = await withReadSnapshot((tx) => resolveSelection(tx, actor, input.board, input.params, input.selection));
    if (!sel.ids.length) throw new DomainError("validation", "Nothing is selected.");
    if (sel.total > BULK_LIMITS.max)
      throw new DomainError("validation", `That's ${sel.total.toLocaleString("en-GB")} records: a batch can change at most ${BULK_LIMITS.max.toLocaleString("en-GB")}. Narrow the filter first.`);
    if (sel.ids.length > BULK_LIMITS.inline) {
      if (sel.ids.length > BULK_LIMITS.confirm && !input.confirmed) return { ok: true, data: { status: "confirm", count: sel.ids.length } };
      const jobId = await startBulkJob(actor, sel.boardId, sel.ids, input.op);
      return { ok: true, data: { status: "queued", jobId, count: sel.ids.length } };
    }
    const summary = await withCommandTx(async (tx) => {
      const outcomes = await bulkApply({ tx, actor, cause: "command" }, sel.boardId, sel.ids, input.op, { budget: copyBudget(input.op) });
      return {
        ...await summarise(tx, actor, outcomes, await wroteUndo(tx, actor)),
        ...(input.op.kind === "restore" ? { bookingClash: await bookingClash(tx, actor, outcomes.flatMap((o) => (o.ok ? [o.id] : []))) } : {}),
      };
    });
    return { ok: true, data: { status: "done", summary } };
  } catch (e) {
    return toUiError(e);
  }
}

export async function startBulkJob(actor: Actor, boardId: Id, ids: Id[], op: BulkOp): Promise<Id> {
  const id = newId();
  await withCommandTx(async (tx) => {
    await assertNoRunningBatch(tx, actor, true);
    await tx.execute(sql`
      INSERT INTO bulk_job (id, workspace_id, board_id, requested_by, op, label, record_ids)
      VALUES (${id}, ${actor.principal.workspaceId}, ${boardId}, ${actor.principal.id}, ${JSON.stringify(op)}::jsonb,
              ${labelOf(op, ids.length)}, ${`{${ids.join(",")}}`}::uuid[])`);
    await enqueueJob(tx, "bulk.run", { bulkId: id, acting: actingAs(actor) });
  });
  return id;
}

export interface BulkJobView {
  id: Id; label: string; status: "running" | "done" | "failed"; total: number; processed: number;
  summary: BulkSummary; failure: string | null;
}

interface JobRow {
  id: Id; board_id: Id; requested_by: Id; op: BulkOp; label: string; record_ids: Id[] | string; next_idx: number;
  changed_count: number; skipped: Array<{ id: Id; number: number | null; message: string }>; skipped_count: number;
  status: BulkJobView["status"]; failure: string | null; undo_entry_id: string | null; created_count: number;
}

const idsOf = (r: JobRow): Id[] => (Array.isArray(r.record_ids) ? r.record_ids : String(r.record_ids).replace(/^\{|\}$/g, "").split(",").filter(Boolean));

async function loadJob(tx: Tx, actor: Actor, id: Id, lock = false): Promise<JobRow> {
  if (!isUuid(id)) throw notFound();
  const r = await one<JobRow>(tx, sql`
    SELECT * FROM bulk_job WHERE id = ${id} AND workspace_id = ${actor.principal.workspaceId} AND requested_by = ${actor.principal.id}
    ${lock ? sql`FOR UPDATE` : sql``}`);
  if (!r) throw notFound();
  return r;
}

const viewOf = (r: JobRow): BulkJobView => ({
  id: r.id, label: r.label, status: r.status, total: idsOf(r).length, processed: r.next_idx, failure: r.failure,
  summary: { changed: r.changed_count, skipped: r.skipped, skippedCount: r.skipped_count, created: [], undoable: r.status === "done" && r.undo_entry_id !== null },
});

/** Progress, for the person who started it only (anyone else: not_found). */
export async function getBulkJob(actor: Actor, id: Id): Promise<UiState<BulkJobView>> {
  try {
    return { ok: true, data: await withReadSnapshot(async (tx) => {
      const row = await loadJob(tx, actor, id);
      const view = viewOf(row);
      if (row.status === "done" && row.op.kind === "restore") view.summary.bookingClash = await bookingClash(tx, actor, idsOf(row).filter((x) => !row.skipped.some((s) => s.id === x)));
      return view;
    }) };
  } catch (e) {
    return toUiError(e);
  }
}

/**
 * Runs as the requester as they are NOW (actingActor). Resumes at the committed `next_idx` under the job's row
 * lock, so a retry or a second runner never writes a record twice. The job's undo entry is locked BEFORE the
 * job row and before any write (the order an Undo takes them), so an Undo of the batch and a batch never
 * overlap. An Undo stops the job; the next batch sees that and ends. Returns whether more remain.
 */
export async function runBulkBatch(actor: Actor, id: Id, opts: { batch?: number; budgetMs?: number } = {}): Promise<boolean> {
  return withCommandTx(async (tx) => {
    const peek = await loadJob(tx, actor, id);
    const lockEntry = (entry: string | null) => entry ? tx.execute(sql`SELECT id FROM undo_entry WHERE id = ${entry} FOR UPDATE`) : null;
    await lockEntry(peek.undo_entry_id);
    const job = await loadJob(tx, actor, id, true);
    if (job.status !== "running") return false;
    if (job.undo_entry_id !== peek.undo_entry_id) await lockEntry(job.undo_entry_id); // a twin runner set it meanwhile
    const all = idsOf(job);
    const slice = all.slice(job.next_idx, job.next_idx + (opts.batch ?? BULK_BATCH.size));
    const deadline = Date.now() + (opts.budgetMs ?? BULK_BATCH.budgetMs);
    const budget = copyBudget(job.op, job.created_count);
    const startLeft = budget?.left ?? 0;
    const startedAt = new Map((await rows<{ id: Id; v: number }>(tx, sql`
      SELECT e.record_id AS id, max(e.record_version) AS v FROM record_event e JOIN bulk_job j ON j.id = ${id} AND e.created_at <= j.created_at
      WHERE e.record_id = ANY(${`{${slice.join(",")}}`}::uuid[]) GROUP BY e.record_id`)).map((r) => [r.id, Number(r.v)]));
    let outcomes: RowOutcome[];
    try {
      outcomes = await bulkApply({ tx, actor, cause: "command" }, job.board_id, slice, job.op, { deadline, budget, startedAt });
    } catch (e) {
      if (!isDomainError(e)) throw e;
      await tx.execute(sql`UPDATE bulk_job SET status = 'failed', failure = ${e.message}, updated_at = now(), finished_at = now() WHERE id = ${id}`);
      return false;
    }
    const s = await summarise(tx, actor, outcomes);
    // One undo step for the whole job: this transaction's entry joins the job's first one.
    const mine = await one<{ id: string }>(tx, sql`SELECT id::text FROM undo_entry WHERE principal_id = ${actor.principal.id} AND txid = pg_current_xact_id()`);
    let undoId = job.undo_entry_id;
    if (mine) {
      const target = undoId ? await one<{ id: string }>(tx, sql`SELECT id::text FROM undo_entry WHERE id = ${undoId} AND state = 'done'`) : null;
      if (target) {
        await tx.execute(sql`UPDATE undo_entry SET events = events || (SELECT events FROM undo_entry WHERE id = ${mine.id}) WHERE id = ${target.id}`);
        await tx.execute(sql`DELETE FROM undo_entry WHERE id = ${mine.id}`);
      } else undoId = mine.id;
    }
    const next = job.next_idx + outcomes.length;
    const done = next >= all.length;
    const room = Math.max(0, MAX_REPORTED - job.skipped.length);
    await tx.execute(sql`
      UPDATE bulk_job SET next_idx = ${next}, changed_count = changed_count + ${s.changed}, created_count = created_count + ${budget ? startLeft - budget.left : 0},
        skipped = skipped || ${JSON.stringify(s.skipped.slice(0, room))}::jsonb, skipped_count = skipped_count + ${s.skippedCount},
        undo_entry_id = ${undoId}, status = ${done ? "done" : "running"}, updated_at = now(), finished_at = ${done ? sql`now()` : sql`NULL`}
      WHERE id = ${id}`);
    // The next batch queues BEHIND the automation dispatches this one offered (same queue, later),
    // so a large batch never races ahead of the runs its records start.
    if (!done) await enqueueJob(tx, "bulk.run", { bulkId: id, acting: actingAs(actor) }, { idempotencyKey: `bulk.run:${id}:${next}` });
    return !done;
  }, { statementTimeoutMs: BATCH_STATEMENT_TIMEOUT_MS });
}

export async function runBulkJob(payload: Record<string, unknown>): Promise<void> {
  const actor = await withReadSnapshot((tx) => actingActor(tx, actingFrom(payload)));
  await runBulkBatch(actor, String(payload.bulkId));
}

/** Never a private board from a shared one. */
export async function moveTargets(actor: Actor, boardKey: string): Promise<UiState<Array<{ key: string; name: string }>>> {
  try {
    return { ok: true, data: await withReadSnapshot(async (tx) => {
      const { board } = await resolveBoard(tx, actor, boardKey);
      const scope = await loadAccessScope(tx, actor);
      return [...scope.boards.values()]
        .filter((b) => b.id !== board.id && b.objectTypeId === board.objectTypeId && !b.archivedAt && presetAllows(grantOn(scope, b.id).preset, "create", false)
          && (b.visibility !== "private" || board.visibility === "private"))
        .map((b) => ({ key: b.key, name: b.name })).sort((a, b) => a.name.localeCompare(b.name));
    }) };
  } catch (e) {
    return toUiError(e);
  }
}
