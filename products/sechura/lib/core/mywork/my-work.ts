import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { fieldReadOnly, presetAllows } from "@/lib/access/decision";
import { onLiveBoard, recordReadPredicate } from "@/lib/access/predicate";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { ident } from "../ddl/manager";
import { reachableTypes } from "../inbox/readable";
import { todayIn } from "../query/list";
import { rolesOf } from "../roles";
import { DEFAULT_WEEK_START, isWeekStart, startOfWeek, type WeekStart } from "../workspace/clock";
import type { FieldDef, Id, StageCategory, StageDef } from "../types";

/**
 * Every record that names the actor and that they can read NOW: recordReadPredicate is ANDed per type, so
 * a record on a board they lost is gone even if they are still named on it. Archived records, and an archived
 * board's, are left out;
 * done/cancelled only on request.
 * The type's roles say which person fields count, its deadline and its status; a record is done once the
 * DEADLINE's own status is. A date range is due on its last day; a datetime on its date in the workspace
 * timezone.
 */
export type MyWorkGrouping = "due" | "stage";

export interface MyWorkItem {
  recordId: Id; displayId: string; title: string;
  /** Only when the reader holds the board. */
  typeId: Id; typeName: string; boardId: Id | null; boardName: string | null;
  due: string | null; dueFieldName: string | null;
  stage: { key: string; label: string; colour: string; category: StageCategory } | null;
  /** The person fields naming the actor. */
  via: string[];
  /** The deadline's status is done or cancelled. */
  done?: boolean;
  /**
   * Ticking it off: that status's field, the stage it is in now and the first done one. Null where there is none, or
   * the board does not let them change it; a rule of the record can still refuse it.
   */
  tick?: { field: string; at: string | null; to: string } | null;
  updatedAt: Date;
}
export interface MyWorkGroup { key: string; label: string; items: MyWorkItem[] }
export interface MyWork { today: string; items: MyWorkItem[]; groups: MyWorkGroup[]; truncated: boolean }

export interface MyWorkRead { items: MyWorkItem[]; truncated: boolean; today: string; weekStart: WeekStart; scope: AccessScope }

export const MY_WORK_PER_TYPE = 500;

/** Null with no deadline. */
export function dueDay(f: FieldDef | undefined, tz: string): SQL {
  if (!f) return sql`NULL::date`;
  const c = sql`r.${ident(f.columnName!)}`;
  if (f.type === "date") return c;
  if (f.type === "datetime") return sql`(${c} AT TIME ZONE ${tz})::date`;
  return sql`(upper(${c}) - 1)`;
}

export const dueExpr = (f: FieldDef | undefined, tz: string): SQL => sql`${dueDay(f, tz)}::text`;

export interface MyWorkOptions { includeDone?: boolean; groupBy?: MyWorkGrouping; now?: Date; dueBy?: string; only?: Id; perType?: number }

/** `dueBy`: only items due on or before it. `only`: that one record. */
export async function myWorkItems(tx: Tx, actor: Actor, opts: MyWorkOptions = {}): Promise<MyWorkRead> {
  const scope = await loadAccessScope(tx, actor);
  const ws = await one<{ timezone: string; week_start: string }>(tx, sql`SELECT timezone, week_start FROM workspace WHERE id = ${actor.principal.workspaceId}`);
  const tz = ws?.timezone ?? "Europe/London";
  const weekStart = isWeekStart(ws?.week_start) ? ws.week_start : DEFAULT_WEEK_START;
  const today = todayIn(tz, opts.now);
  const me = actor.principal.id;
  const perType = opts.perType ?? MY_WORK_PER_TYPE;
  const items: MyWorkItem[] = [];
  let truncated = false;
  if (actor.principal.kind === "client" || actor.principal.kind === "automation") return { items, truncated, today, weekStart, scope };

  const writes = capabilitiesOf(actor).has("records.write");
  for (const d of await reachableTypes(tx, scope)) {
    // Only fields the reader can see count: a hidden person field naming them would otherwise put the record
    // here and tell them so.
    const roles = rolesOf(d, scope.rules.hidden);
    const people = roles.myWorkPeople;
    if (!people.length) continue;
    const named = people.map((f) => f.type === "person"
      ? sql`r.${ident(f.columnName!)} = ${me}::uuid`
      : sql`EXISTS (SELECT 1 FROM record_multi mw WHERE mw.record_id = r.id AND mw.field_id = ${f.id}::uuid AND mw.value = ${me}::uuid)`);
    const due = roles.deadline.field ?? undefined;
    const status = roles.status;
    const stages: StageDef[] = status ? d.stages.get(status.id) ?? [] : [];
    const tracked = roles.deadline.status;
    const closed = (tracked ? d.stages.get(tracked.id) ?? [] : []).filter((s) => s.category === "done" || s.category === "cancelled").map((s) => s.id);
    const doneStage = writes && tracked && !fieldReadOnly(scope, tracked.id)
      ? (d.stages.get(tracked.id) ?? []).filter((s) => s.category === "done" && !s.archivedAt).sort((a, b) => a.position - b.position)[0] : undefined;
    const conds: SQL[] = [sql`r.archived_at IS NULL`, recordReadPredicate(scope, d, "r"), onLiveBoard(scope, "r"), sql`(${sql.join(named, sql` OR `)})`];
    if (!opts.includeDone && tracked && closed.length)
      conds.push(sql`(r.${ident(tracked.columnName!)} IS NULL OR r.${ident(tracked.columnName!)} <> ALL(ARRAY[${sql.join(closed.map((s) => sql`${s}`), sql`, `)}]::uuid[]))`);
    if (opts.only) conds.push(sql`r.id = ${opts.only}::uuid`);
    if (opts.dueBy) {
      if (!due) continue;
      conds.push(sql`${dueExpr(due, tz)} <= ${opts.dueBy}`);
    }
    const closedIds = sql`ARRAY[${sql.join(closed.map((s) => sql`${s}`), sql`, `)}]::uuid[]`;
    const done = tracked && closed.length ? sql`COALESCE(r.${ident(tracked.columnName!)} = ANY(${closedIds}), false)` : sql`false`;
    const via = sql`array_remove(ARRAY[${sql.join(people.map((f, i) => sql`CASE WHEN ${named[i]!} THEN ${f.name}::text END`), sql`, `)}]::text[], NULL)`;
    const found = await rows<{ id: Id; title: string; number: string; board_id: Id; due: string | null; stage: Id | null; tracked: Id | null; via: string[]; updated_at: Date; done: boolean }>(tx, sql`
      SELECT r.id, r.title, r.number::text AS number, r.board_id, ${dueExpr(due, tz)} AS due,
             ${status ? sql`r.${ident(status.columnName!)}` : sql`NULL::uuid`} AS stage, ${tracked ? sql`r.${ident(tracked.columnName!)}` : sql`NULL::uuid`} AS tracked, ${via} AS via, r.updated_at, ${done} AS done
      FROM ${ident(d.tableName)} r WHERE ${sql.join(conds, sql` AND `)}
      ORDER BY 5 NULLS LAST, r.id LIMIT ${perType + 1}`);
    if (found.length > perType) truncated = true;
    for (const r of found.slice(0, perType)) {
      const s = stages.find((x) => x.id === r.stage);
      const b = scope.grants.has(r.board_id) ? scope.boards.get(r.board_id) : undefined;
      items.push({
        recordId: r.id, displayId: `${d.numberPrefix}-${r.number}`, title: r.title,
        typeId: d.id, typeName: d.name, boardId: b ? r.board_id : null, boardName: b?.name ?? null,
        due: r.due, dueFieldName: due?.name ?? null,
        stage: s ? { key: s.key, label: s.label, colour: s.colour, category: s.category } : null,
        via: r.via, updatedAt: toDate(r.updated_at)!, done: r.done,
        tick: tracked && doneStage && presetAllows(scope.grants.get(r.board_id)?.preset ?? null, "stage", true)
          ? { field: tracked.key, at: d.stages.get(tracked.id)?.find((x) => x.id === r.tracked)?.key ?? null, to: doneStage.key } : null,
      });
    }
  }
  items.sort((a, b) => (a.due ?? "9999") < (b.due ?? "9999") ? -1 : (a.due ?? "9999") > (b.due ?? "9999") ? 1 : a.displayId.localeCompare(b.displayId, "en-GB", { numeric: true }));
  return { items, truncated, today, weekStart, scope };
}

/** Adds `days` to a YYYY-MM-DD date. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Relative to `today`. Weeks start on the workspace's first day (Monday unless set). */
export function dueBucket(due: string | null, today: string, weekStart: WeekStart = DEFAULT_WEEK_START): { key: string; label: string } {
  if (!due) return { key: "none", label: "No due date" };
  if (due < today) return { key: "overdue", label: "Overdue" };
  if (due === today) return { key: "today", label: "Today" };
  const endOfWeek = addDays(startOfWeek(today, weekStart), 6);
  if (due <= endOfWeek) return { key: "this_week", label: "This week" };
  if (due <= addDays(endOfWeek, 7)) return { key: "next_week", label: "Next week" };
  return { key: "later", label: "Later" };
}

const DUE_ORDER = ["overdue", "today", "this_week", "next_week", "later", "none", "closed"];
const STAGE_ORDER: Array<StageCategory | "none"> = ["open", "waiting", "none", "done", "cancelled"];
const STAGE_LABEL: Record<StageCategory | "none", string> = { open: "Open", waiting: "Waiting", done: "Done", cancelled: "Cancelled", none: "No stage" };

export function groupMyWork(items: MyWorkItem[], today: string, by: MyWorkGrouping, weekStart: WeekStart = DEFAULT_WEEK_START): MyWorkGroup[] {
  const groups = new Map<string, MyWorkGroup>();
  for (const it of items) {
    const closed = it.done ?? (it.stage?.category === "done" || it.stage?.category === "cancelled");
    const g = by === "stage"
      ? { key: it.stage?.category ?? "none", label: STAGE_LABEL[it.stage?.category ?? "none"] }
      : closed ? { key: "closed", label: "Done" } : dueBucket(it.due, today, weekStart);
    const cur = groups.get(g.key) ?? { ...g, items: [] };
    cur.items.push(it);
    groups.set(g.key, cur);
  }
  const order: string[] = by === "stage" ? STAGE_ORDER : DUE_ORDER;
  return [...groups.values()].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
}

export async function myWork(tx: Tx, actor: Actor, opts: MyWorkOptions = {}): Promise<MyWork> {
  const { items, truncated, today, weekStart } = await myWorkItems(tx, actor, opts);
  return { today, items, truncated, groups: groupMyWork(items, today, opts.groupBy ?? "due", weekStart) };
}
