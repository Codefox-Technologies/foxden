import { sql } from "drizzle-orm";
import { rows, writeTogether, type Tx } from "@/lib/db/tx";
import { enqueueJob } from "@/lib/jobs/service";
import type { RecordChange } from "../records/hooks";
import type { Id } from "../types";
import { loadGraph, type CNode, type Graph, type How } from "./graph";

/**
 * Every command that changes an input writes `computed_dirty` rows for the TRANSITIVE closure of dependent
 * fields, in its own transaction. `pending_since` is set only on insert and never raised. `latest` is drawn
 * from the sequence inside DO UPDATE: EXCLUDED.latest was drawn before this writer waited on the row lock and
 * could lower it. Rows are upserted in (record, field) order, so two writers lock overlapping sets in one
 * order. A job is queued only for a record whose row this write INSERTED, or whose row was armed longer ago
 * than `REARM_AFTER`, because its job may be dead.
 */

/** `dirtied`: the inputs are computed fields whose rows on these records are dirty (so their readers elsewhere wait). */
export interface Seed { typeId: Id; recordIds: Id[]; inputs: string[]; dirtied?: boolean }
export interface Edge { fieldId: Id; from: Id; to: Id }

/** Above this many newly dirty records one sweep job is queued instead of one job each. */
const PER_RECORD_JOBS = 50;
/** A dirty row older than this gets a fresh job on the next write (settle budget is 2 s). */
const REARM_AFTER = "30 seconds";

export async function invalidateComputed(
  tx: Tx, workspaceId: Id, seeds: Seed[],
  opts: { edges?: Edge[]; direct?: Array<{ recordId: Id; node: CNode }>; exclude?: Set<string>; graph?: Graph; sweep?: boolean } = {},
): Promise<void> {
  const g = opts.graph ?? (await loadGraph(tx, workspaceId));
  if (!g.nodes.size) return;
  // A pair reached only from an input that this same pass dirtied on ANOTHER record is inserted `waiting` and
  // gets no job: that input's recalculation wakes it (topological order).
  const pairs = new Map<string, { r: Id; f: Id; waiting: boolean }>();
  const queue: Array<Seed & { waiting?: boolean }> = [];
  const add = (node: CNode, ids: Id[], waiting = false) => {
    const fresh: Id[] = [];
    for (const r of ids) {
      const k = `${r}:${node.fieldId}`;
      if (opts.exclude?.has(k)) continue;
      const cur = pairs.get(k);
      if (cur) { if (!waiting) cur.waiting = false; continue; }
      pairs.set(k, { r, f: node.fieldId, waiting });
      fresh.push(r);
    }
    if (fresh.length) queue.push({ typeId: node.typeId, recordIds: fresh, inputs: [node.fieldId], waiting, dirtied: true });
  };

  for (const d of opts.direct ?? []) add(d.node, [d.recordId]);
  // Link changes invalidate lookups and rollups on BOTH ends.
  for (const e of opts.edges ?? []) {
    for (const { node, side } of g.linkEdges.get(e.fieldId) ?? []) add(node, [side === "from" ? e.from : e.to]);
  }
  queue.push(...seeds.filter((s) => s.recordIds.length && s.inputs.length));

  while (queue.length) {
    const s = queue.shift()!;
    for (const input of s.inputs) {
      for (const { node, how } of g.dependents.get(`${s.typeId}:${input}`) ?? []) {
        // Same record: computed in the same pass, in rank order, so it waits only if its input does.
        add(node, await reach(tx, how, s.recordIds, node.typeId), how.k === "self" ? !!s.waiting : !!s.dirtied);
      }
    }
  }
  if (!pairs.size) return;
  await markDirty(tx, workspaceId, [...pairs.values()], opts.sweep);
}

async function reach(tx: Tx, how: How, ids: Id[], typeId: Id): Promise<Id[]> {
  if (how.k === "self") return ids;
  if (ids.length > 10_000) {
    const out = new Set<Id>();
    for (let i = 0; i < ids.length; i += 10_000) for (const r of await reach(tx, how, ids.slice(i, i + 10_000), typeId)) out.add(r);
    return [...out];
  }
  const list = sql`ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]`;
  if (how.k === "linkFrom")
    return (await rows<{ id: Id }>(tx, sql`SELECT DISTINCT from_record AS id FROM record_link WHERE field_id = ${how.edgeField} AND to_record = ANY(${list})`)).map((r) => r.id);
  if (how.k === "linkTo")
    return (await rows<{ id: Id }>(tx, sql`SELECT DISTINCT to_record AS id FROM record_link WHERE field_id = ${how.edgeField} AND from_record = ANY(${list})`)).map((r) => r.id);
  return (await rows<{ id: Id }>(tx, sql`
    SELECT DISTINCT p.id FROM record_index c JOIN record_index p ON p.id = c.parent_id
    WHERE c.id = ANY(${list}) AND p.object_type_id = ${typeId}`)).map((r) => r.id);
}

/**
 * One compute job per record with a row inserted not `waiting` (or a stale row, re-armed), or one `sweep` for
 * them all. An existing row keeps its flag.
 */
export async function markDirty(tx: Tx, workspaceId: Id, pairs: Array<{ r: Id; f: Id; waiting?: boolean }>, sweep = false): Promise<void> {
  const sorted = [...pairs].sort((a, b) => (a.r === b.r ? (a.f < b.f ? -1 : 1) : a.r < b.r ? -1 : 1));
  const inserted = new Set<Id>();
  const stale = new Set<Id>();
  for (let i = 0; i < sorted.length; i += 5_000) {
    const chunk = sorted.slice(i, i + 5_000);
    const out = await rows<{ record_id: Id; inserted: boolean; waiting: boolean; stale: boolean }>(tx, sql`
      INSERT INTO computed_dirty (record_id, field_id, workspace_id, pending_since, latest, waiting)
      SELECT x.r, x.f, ${workspaceId}::uuid, e.v, e.v, x.w
      FROM unnest(ARRAY[${sql.join(chunk.map((p) => sql`${p.r}`), sql`, `)}]::uuid[],
                  ARRAY[${sql.join(chunk.map((p) => sql`${p.f}`), sql`, `)}]::uuid[],
                  ARRAY[${sql.join(chunk.map((p) => sql`${!!p.waiting}`), sql`, `)}]::boolean[]) AS x(r, f, w)
      CROSS JOIN (SELECT nextval('computed_epoch') AS v) e
      ORDER BY x.r, x.f
      ON CONFLICT (record_id, field_id) DO UPDATE SET latest = nextval('computed_epoch')
      RETURNING record_id, (xmax = 0) AS inserted, waiting, dirtied_at < clock_timestamp() - ${REARM_AFTER}::interval AS stale`);
    for (const o of out) {
      if (o.inserted && !o.waiting) inserted.add(o.record_id);
      else if (o.stale) stale.add(o.record_id);
    }
  }
  if (stale.size) {
    // `dirtied_at` = when the row was last armed: re-arm at most once per REARM_AFTER.
    await tx.execute(sql`UPDATE computed_dirty SET dirtied_at = clock_timestamp()
      WHERE record_id = ANY(ARRAY[${sql.join([...stale].map((r) => sql`${r}`), sql`, `)}]::uuid[])`);
    for (const r of stale) inserted.add(r);
  }
  if (!inserted.size) return;
  if (sweep || inserted.size > PER_RECORD_JOBS) {
    await enqueueJob(tx, "compute.recalc", { workspaceId, sweep: true }, { queue: "compute" });
    return;
  }
  for (const recordId of inserted) await enqueueJob(tx, "compute.recalc", { workspaceId, recordId }, { queue: "compute" });
}

/**
 * Only the reader that set a `waiting` flag can be woken, so each wait costs one job. The records are returned
 * so the waker's job can run them at once; the queued job is the durable fallback.
 */
export async function wakeWaiting(tx: Tx, workspaceId: Id, g: Graph, typeId: Id, recordId: Id, fieldIds: Id[]): Promise<Id[]> {
  const woken = new Set<Id>();
  for (const f of fieldIds) {
    for (const { node, how } of g.dependents.get(`${typeId}:${f}`) ?? []) {
      if (how.k === "self") continue; // same record: computed in the same pass, in rank order
      const readers = how.k === "linkFrom"
        ? sql`SELECT from_record FROM record_link WHERE field_id = ${how.edgeField} AND to_record = ${recordId}`
        : how.k === "linkTo"
          ? sql`SELECT to_record FROM record_link WHERE field_id = ${how.edgeField} AND from_record = ${recordId}`
          : sql`SELECT p.id FROM record_index c JOIN record_index p ON p.id = c.parent_id WHERE c.id = ${recordId} AND p.object_type_id = ${node.typeId}`;
      for (const w of await rows<{ record_id: Id }>(tx, sql`
        UPDATE computed_dirty SET waiting = false, dirtied_at = clock_timestamp()
        WHERE field_id = ${node.fieldId} AND waiting AND record_id IN (${readers})
        RETURNING record_id`)) woken.add(w.record_id);
    }
  }
  if (woken.size > PER_RECORD_JOBS) {
    await enqueueJob(tx, "compute.recalc", { workspaceId, sweep: true }, { queue: "compute" });
    return [];
  }
  for (const r of woken) await enqueueJob(tx, "compute.recalc", { workspaceId, recordId: r }, { queue: "compute" });
  return [...woken];
}

/**
 * A board move changes no value, except a lookup through selected boards or an AI assignee suggestion (input
 * "$board"). A comment touches no field.
 */
export async function computedWriteHook(tx: Tx, change: RecordChange): Promise<void> {
  const rec = change.record;
  const ws = rec.workspaceId;
  const g = await loadGraph(tx, ws);
  if (!g.nodes.size) return;
  const T = rec.objectTypeId;
  const seeds: Seed[] = [];
  const direct: Array<{ recordId: Id; node: CNode }> = [];
  const one = (inputs: string[]) => seeds.push({ typeId: T, recordIds: [rec.id], inputs });
  switch (change.kind) {
    case "created":
      for (const node of g.byType.get(T) ?? []) direct.push({ recordId: rec.id, node });
      one(["$parent"]);
      break;
    case "archived": case "restored":
      one(["$archived"]);
      break;
    case "reparented": {
      one(["$parent"]);
      const old = change.before?.parentId;
      if (old) {
        // The old parent no longer reaches this record through record_index.
        const [p] = await rows<{ object_type_id: Id }>(tx, sql`SELECT object_type_id FROM record_index WHERE id = ${old}`);
        for (const { node, how } of g.dependents.get(`${T}:$parent`) ?? [])
          if (how.k === "parent" && node.typeId === p?.object_type_id) direct.push({ recordId: old, node });
      }
      break;
    }
    // An AI column suggesting an assignee reads who can be assigned on the record's board.
    case "moved_board":
      one(["$board"]);
      break;
    case "commented": case "reordered":
      break;
    default: {
      const inputs = [...change.touchedFieldIds];
      if (change.before && change.before.title !== rec.title) inputs.push("title");
      one(inputs);
    }
  }
  const edges = [...change.linkDelta.added, ...change.linkDelta.removed];
  await writeTogether(tx, invalidateChanges, [{ ws, seeds, edges, direct, graph: g }]);
}

/** The changes of one command or batch, all in one workspace: one pass over what reads them. */
async function invalidateChanges(tx: Tx, all: Array<{ ws: Id; seeds: Seed[]; edges: Edge[]; direct: Array<{ recordId: Id; node: CNode }>; graph: Graph }>): Promise<void> {
  await invalidateComputed(tx, all[0]!.ws, all.flatMap((x) => x.seeds), { edges: all.flatMap((x) => x.edges), direct: all.flatMap((x) => x.direct), graph: all[0]!.graph, sweep: all.length > 1 });
}

/** Hours-logged rollups read time entries. */
export async function invalidateTime(tx: Tx, workspaceId: Id, typeId: Id, recordId: Id): Promise<void> {
  await invalidateComputed(tx, workspaceId, [{ typeId, recordIds: [recordId], inputs: ["$time"] }]);
}
