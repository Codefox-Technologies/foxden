import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, readableBoardByKey } from "@/lib/access/boards";
import { fieldHidden } from "@/lib/access/decision";
import { one, rows, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { loadTypeDefs } from "../defs";
import { notFound } from "../errors";
import { listRecords } from "../query/list";
import type { Id, RecordRow } from "../types";
import { boardCalendar, workdaysFor } from "./calendar";
import { criticalPath, type Dep } from "./model";
import { boardScheduleOf, datesOf, type Dates } from "./plan";

export interface Comparison {
  savedAt: string | null;
  baseline: Array<{ id: Id; dates: Dates }>;
  removed: Array<{ displayId: string; title: string }>;
  critical: string[];
}

export interface ComparisonInput {
  board: string; start: string; end: string | null; dependency: string | null;
  save?: boolean; compare?: boolean; critical?: boolean;
}

/**
 * Covers the board whatever the filters or pages rendered. Every record is re-authorised at read time,
 * even a "removed" marker: never send dates or ids for a record no longer visible to this reader.
 */
export async function inspectTimeline(tx: Tx, actor: Actor, input: ComparisonInput): Promise<Comparison> {
  const scope = await loadAccessScope(tx, actor);
  const board = readableBoardByKey(scope, input.board);
  if (!board || board.archivedAt) throw notFound("board");
  const defs = await loadTypeDefs(tx, board.objectTypeId);
  function field(key: string, types: string[]) {
    const f = defs.fields.find((x) => x.key === key && !x.archivedAt && types.includes(x.type));
    if (!f || fieldHidden(scope, f.id)) throw notFound();
    return f;
  }
  const start = field(input.start, ["date", "date_range", "datetime"]);
  const end = input.end ? field(input.end, ["date", "datetime"]) : null;
  const dep = input.dependency ? field(input.dependency, ["dependency", "link"]) : null;
  const owner = actor.principal.id;
  const where = sql`board_id = ${board.id} AND created_by = ${owner} AND start_field_id = ${start.id} AND end_field_id IS NOT DISTINCT FROM ${end?.id ?? null}::uuid`;
  if (input.save) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"baseline:" + board.id + ":" + owner}, 0))`);
  const visible = new Map<Id, Pick<RecordRow, "displayId" | "title">>();
  const current = new Map<Id, Dates>();
  let cursor: string | null = null;
  do {
    const page = await listRecords(tx, actor, { boardIds: [board.id], includeArchived: !!input.compare, limit: 200, cursor });
    for (const row of page.rows) {
      visible.set(row.id, { displayId: row.displayId, title: row.title });
      const d = datesOf(row, { start, end });
      if (d && !row.archivedAt) current.set(row.id, d);
    }
    cursor = page.nextCursor;
  } while (cursor);
  if (input.save) {
    await tx.execute(sql`DELETE FROM timeline_baseline WHERE ${where}`);
    const id = newId();
    await tx.execute(sql`INSERT INTO timeline_baseline(id, workspace_id, board_id, name, start_field_id, end_field_id, created_by)
      VALUES (${id}, ${board.workspaceId}, ${board.id}, 'Baseline', ${start.id}, ${end?.id ?? null}, ${owner})`);
    await tx.execute(sql`INSERT INTO timeline_baseline_item(baseline_id, record_id, start_value, end_value)
      SELECT ${id}, k::uuid, v->>'start', v->>'end' FROM jsonb_each(${JSON.stringify(Object.fromEntries(current))}::jsonb) AS s(k,v)`);
  }
  const out: Comparison = { savedAt: null, baseline: [], removed: [], critical: [] };
  if (input.compare || input.save) {
    const saved = await one<{ id: Id; at: string }>(tx, sql`SELECT id, created_at::text AS at FROM timeline_baseline WHERE ${where} ORDER BY created_at DESC LIMIT 1`);
    if (saved) {
      out.savedAt = saved.at;
      const snapshot = await rows<Dates & { id: Id }>(tx, sql`SELECT record_id AS id, start_value AS start, end_value AS "end" FROM timeline_baseline_item WHERE baseline_id = ${saved.id}`);
      for (const { id, ...dates } of snapshot) {
        if (current.has(id)) out.baseline.push({ id, dates });
        else if (visible.has(id)) out.removed.push(visible.get(id)!);
      }
    }
  }
  if (input.critical && dep && current.size) {
    const calendar = workdaysFor(await boardCalendar(tx, board.workspaceId, await boardScheduleOf(tx, board.id)));
    const tasks = [...current].map(([id, d]) => {
      const s = calendar.startIndex(d.start.slice(0, 10));
      return { id, s, e: Math.max(s, calendar.endIndex((d.end ?? d.start).slice(0, 10))) };
    });
    const ids = "{" + [...current.keys()].join(",") + "}";
    const deps = await rows<Dep>(tx, sql`SELECT to_record AS pred, from_record AS succ, dep_type AS type, lag_days AS lag FROM record_link
      WHERE field_id = ${dep.id} AND from_record = ANY(${ids}::uuid[]) AND to_record = ANY(${ids}::uuid[])`);
    out.critical = criticalPath(tasks, deps).tasks;
  }
  return out;
}
