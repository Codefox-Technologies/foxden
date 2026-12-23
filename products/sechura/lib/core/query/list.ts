import { boardsByType } from "../records/link-targets";
import { sql, type SQL } from "drizzle-orm";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { recordReadPredicate } from "@/lib/access/predicate";
import type { Actor } from "@/lib/access/actor";
import { oncePerSnapshot, one, rows, type Tx } from "@/lib/db/tx";
import { ident } from "../ddl/manager";
import { loadTypeDefs } from "../defs";
import { DomainError } from "../errors";
import { maskHiddenParents } from "../records/read";
import { fromType, hasMultiValues, loadMulti, mapRecord, selectRecord, toApi } from "../records/rows";
import type { FieldDef, Id, ObjectTypeDef, RecordRow } from "../types";
import type { Condition, Operand, SortSpec } from "./ast";
import { compileCondition, computedValueExpr, resolveOperand, searchPredicate, sortExpr, type CompileContext, type EvalEnv, type SortKey } from "./compile";
import { loadGraph } from "../computed/graph";
import { maskComputed, operandSourceTypes } from "../computed/sources";
import { fieldType, isComputed } from "../fields/registry";
import { bindingOf, checkCursorValues, openCursor, signCursor } from "./cursor";

/**
 * The access predicate is ALWAYS ANDed in; filter, sort, group and search operands are authorised by the
 * compiler. Missing values sort last in both directions; `id` is the final tie-breaker. Without a sort, a
 * list is in its board's manual order (`rank`). Run inside `withReadSnapshot` so definitions and rows
 * share one snapshot.
 */
export interface ListQuery {
  boardIds: Id[];              // All of one object type
  filter?: Condition | null;
  sort?: SortSpec[];
  limit?: number;              // At most 200, default 50
  cursor?: string | null;      // Signed keyset cursor (./cursor.ts)
  includeArchived?: boolean;
  search?: string;
  /** Jobs that start inside or run into the window. */
  timedWindow?: { start: string; duration?: string; from: string; until: string };
}
export interface ListResult { rows: RecordRow[]; nextCursor: string | null }

export const MAX_LIMIT = 200;

/** A link field's titles differ by reader, so a group key would be a different set for each viewer. */
export function cantGroup(f: FieldDef): DomainError {
  return new DomainError("validation", fieldType(f.type).storage === "link"
    ? `${f.name} can't be used to group: add a lookup of the linked record's title and group by that.`
    : `${f.name} can't be used to group.`);
}

interface Prepared { cc: CompileContext; where: SQL; defs: ObjectTypeDef }

/** Today's date in a timezone, as YYYY-MM-DD. */
export function todayIn(timezone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export async function compileContextFor(tx: Tx, scope: AccessScope, defs: ObjectTypeDef, now = new Date()): Promise<CompileContext> {
  const ws = await oncePerSnapshot(tx, "workspace.timezone", defs.workspaceId, () => one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${defs.workspaceId}`));
  const timezone = ws?.timezone ?? "Europe/London";
  const targets = new Map<Id, ObjectTypeDef>([[defs.id, defs]]);
  for (const f of defs.fields) {
    const t = f.options.targetObjectTypeId;
    if (t && !targets.has(t)) targets.set(t, await loadTypeDefs(tx, t));
    if (f.options.targetBoardIds)
      for (const id of boardsByType(scope, f.options.targetBoardIds).keys()) if (!targets.has(id)) targets.set(id, await loadTypeDefs(tx, id));
  }
  // The `parent` attribute checks the parent's readability against its type.
  for (const d of [...targets.values()])
    for (const p of d.allowedParentTypeIds) if (!targets.has(p)) targets.set(p, await loadTypeDefs(tx, p));
  // Computed operands probe their source types' tables.
  const graph = await loadGraph(tx, defs.workspaceId);
  for (const d of [...targets.values()])
    for (const n of graph.byType.get(d.id) ?? [])
      for (const t of n.sourceTypes) if (!targets.has(t)) targets.set(t, await loadTypeDefs(tx, t));
  const env: EvalEnv = { me: scope.actor.principal.id, myTeams: scope.actor.teamIds, today: todayIn(timezone, now), now, timezone };
  const computedSources = await operandSourceTypes(tx, graph, targets.keys());
  return { defs, scope, env, lookup: (id) => targets.get(id), computedSources };
}

/**
 * Callers must not pass every board: naming a hidden one is `not_found`. The granted ones, plus ungranted
 * ones holding a record the actor participates in.
 */
export async function listableBoardIds(tx: Tx, scope: AccessScope, typeId: Id): Promise<Id[]> {
  const ofType = [...scope.boards.values()].filter((b) => b.objectTypeId === typeId);
  const out = ofType.filter((b) => scope.grants.has(b.id)).map((b) => b.id);
  const hidden = ofType.filter((b) => !scope.grants.has(b.id)).map((b) => b.id);
  if (!hidden.length) return out;
  const defs = await loadTypeDefs(tx, typeId);
  const seen = await rows<{ board_id: Id }>(tx, sql`
    SELECT DISTINCT r.board_id FROM ${ident(defs.tableName)} r
    WHERE r.board_id = ANY(ARRAY[${sql.join(hidden.map((b) => sql`${b}`), sql`, `)}]::uuid[]) AND ${recordReadPredicate(scope, defs, "r")}`);
  const withRecords = new Set(seen.map((r) => r.board_id));
  return [...out, ...hidden.filter((id) => withRecords.has(id))];
}

async function prepare(tx: Tx, actor: Actor, q: ListQuery): Promise<Prepared> {
  if (!q.boardIds.length) throw new DomainError("validation", "Pick at least one board.");
  const scope = await loadAccessScope(tx, actor);
  const boards = q.boardIds.map((id) => scope.boards.get(id));
  const noBoard = () => new DomainError("not_found", "That board doesn't exist or you can't see it.");
  if (boards.some((b) => !b)) throw noBoard();
  // One where the actor reads no record at all is answered exactly like an unknown id, and before the
  // mixed-type check, so that error can't reveal a hidden board's type either.
  for (const b of boards) {
    if (scope.grants.has(b!.id)) continue;
    const bd = await loadTypeDefs(tx, b!.objectTypeId);
    const any = await one(tx, sql`
      SELECT 1 FROM ${ident(bd.tableName)} r WHERE r.board_id = ${b!.id} AND ${recordReadPredicate(scope, bd, "r")} LIMIT 1`);
    if (!any) throw noBoard();
  }
  const typeIds = new Set(boards.map((b) => b!.objectTypeId));
  if (typeIds.size !== 1) throw new DomainError("validation", "A list can only combine boards of one type.");
  const defs = await loadTypeDefs(tx, [...typeIds][0]!);
  const cc = await compileContextFor(tx, scope, defs);
  const parts: SQL[] = [
    // One board as an equality, so the (board_id, rank) index hands over the default order; over an ANY of one
    // board the planner sorted every row.
    q.boardIds.length === 1 ? sql`r.board_id = ${q.boardIds[0]!}::uuid`
      : sql`r.board_id = ANY(ARRAY[${sql.join(q.boardIds.map((b) => sql`${b}`), sql`, `)}]::uuid[])`,
    recordReadPredicate(scope, defs, "r"),
  ];
  if (!q.includeArchived) parts.push(sql`r.archived_at IS NULL`);
  if (q.filter) parts.push(compileCondition({ ...cc, where: true }, q.filter, "r"));
  if (q.timedWindow) {
    const { start, duration, from, until } = q.timedWindow;
    const at = resolveOperand(defs, { field: start }, cc).expr("r");
    const length = duration ? resolveOperand(defs, { field: duration }, cc) : null;
    const hours = length ? sql`${length.expr("r")} / ${length.field?.type === "duration" ? 60 : 1}::numeric` : sql`1`;
    // A missing or invalid duration gets the same hour as placementTime. A zero-length job still has a start.
    parts.push(sql`${at} < ${until}::timestamptz AND (${at} >= ${from}::timestamptz OR
      extract(epoch FROM (${from}::timestamptz - ${at})) < 3600 * CASE WHEN ${hours} >= 0 THEN ${hours} ELSE 1 END)`);
  }
  if (q.search?.trim()) parts.push(searchPredicate(defs, "r", q.search, scope.public
    ? { title: scope.public.titleShown, fieldIds: scope.public.fieldIds }
    // A field hidden from the reader is never matched: a hit would reveal its value.
    : scope.rules.hidden.size ? { title: true, fieldIds: new Set(defs.fields.filter((f) => !scope.rules.hidden.has(f.id)).map((f) => f.id)) } : undefined));
  return { cc, defs, where: sql.join(parts, sql` AND `) };
}

interface Component { expr: SQL; pgType: string; dir: "asc" | "desc" }

function components(keys: SortKey[]): Component[] {
  // `rank` is never null, so it needs no null component.
  if (!keys.length) return [{ expr: sql`r.rank`, pgType: "text", dir: "asc" }, { expr: sql`r.id`, pgType: "uuid", dir: "asc" }];
  const out: Component[] = [];
  for (const k of keys) {
    out.push({ expr: sql`(${k.expr} IS NULL)`, pgType: "boolean", dir: "asc" });
    out.push({ expr: k.expr, pgType: k.pgType, dir: k.dir });
  }
  out.push({ expr: sql`r.id`, pgType: "uuid", dir: "asc" });
  return out;
}

function afterCursor(comps: Component[], values: unknown[]): SQL {
  // (c1 > v1) OR (c1 = v1 AND ((c2 > v2) OR (c2 = v2 AND …)))  with null-safe equality
  let acc: SQL | null = null;
  for (let i = comps.length - 1; i >= 0; i--) {
    const c = comps[i]!;
    // postgres-js serialises a boolean param by `=== true`, so turn "true"/"false" back into booleans first.
    const raw = values[i] ?? null;
    const val = c.pgType === "boolean" && raw !== null ? raw === true || raw === "true" : raw;
    const v = sql`${val}::${sql.raw(c.pgType)}`;
    const past = c.dir === "asc" ? sql`${c.expr} > ${v}` : sql`${c.expr} < ${v}`;
    acc = acc ? sql`(${past} OR (${c.expr} IS NOT DISTINCT FROM ${v} AND ${acc}))` : past;
  }
  return sql`COALESCE(${acc!}, false)`;
}

/** Everything that shapes the result order and set, not the page size. */
export function cursorBinding(actor: Actor, q: ListQuery): string {
  return bindingOf(actor.principal.id, {
    ...(q.timedWindow ? { timedWindow: q.timedWindow } : {}),
    boardIds: q.boardIds, filter: q.filter ?? null, sort: q.sort ?? [],
    includeArchived: q.includeArchived ?? false, search: q.search?.trim() ?? "",
  });
}

const sortJoins = (keys: SortKey[]): SQL => sql.join(keys.flatMap((k) => (k.join ? [k.join] : [])), sql` `);

/** `max`: the most rows one call reads. A page's own unless the server reads a whole span at once. */
export async function listRecords(tx: Tx, actor: Actor, q: ListQuery, max = MAX_LIMIT): Promise<ListResult> {
  const { cc, defs, where } = await prepare(tx, actor, q);
  const limit = Math.min(Math.max(1, q.limit ?? 50), max);
  const keys = (q.sort ?? []).map((s) => sortExpr(cc, s, "r"));
  const comps = components(keys);
  const conds = [where];
  const binding = cursorBinding(actor, q);
  if (q.cursor) {
    let values: unknown[];
    if (cc.scope.public && q.cursor.startsWith("anchor.")) {
      // A wide public sort can't travel in a URL: recover the keys from the signed last row, under the same
      // query and current permissions.
      const [id] = openCursor(binding, q.cursor.slice(7), 1);
      const anchor = await one<Record<string, unknown>>(tx, sql`
        SELECT ${sql.join(comps.map((c, i) => sql`(${c.expr})::text AS ${sql.identifier(`_k${i}`)}`), sql`, `)}
        FROM ${ident(defs.tableName)} r ${sortJoins(keys)}
        WHERE r.id = ${id}::uuid AND (${where})`);
      if (!anchor) throw new DomainError("validation", "That page link is out of date. Start from the first page.");
      values = comps.map((_, i) => anchor[`_k${i}`] ?? null);
    } else values = openCursor(binding, q.cursor, comps.length);
    checkCursorValues(comps.map((c) => c.pgType), values);
    conds.push(afterCursor(comps, values));
    // The keyset above is an OR, which can't seek the index.
    if (!keys.length) conds.push(sql`r.rank >= ${values[0] as string}::text`);
  }
  const order = sql.join(comps.map((c) => sql`${c.expr} ${sql.raw(c.dir.toUpperCase())}`), sql`, `);
  // The page is chosen over narrow rows (id and sort keys) and only its rows are read whole: building every
  // column before the sort was most of a sorted list's cost at 100k records. The keys come out of the inner
  // query, so the page keeps the exact order and cursor values it chose.
  const keyAs = (i: number) => sql.identifier(`_o${i}`);
  const raw = await rows<Record<string, unknown>>(tx, sql`
    SELECT ${selectRecord(defs)}, ${sql.join(comps.map((_, i) => sql`p.${keyAs(i)}::text AS ${sql.identifier(`_k${i}`)}`), sql`, `)}
    FROM (
      SELECT r.id AS _id, ${sql.join(comps.map((c, i) => sql`${c.expr} AS ${keyAs(i)}`), sql`, `)}
      FROM ${ident(defs.tableName)} r ${sortJoins(keys)}
      WHERE ${sql.join(conds, sql` AND `)}
      ORDER BY ${order}
      LIMIT ${limit + 1}
    ) p JOIN (${fromType(defs)}) ON r.id = p._id
    ORDER BY ${sql.join(comps.map((c, i) => sql`p.${keyAs(i)} ${sql.raw(c.dir.toUpperCase())}`), sql`, `)}`);
  const page = raw.slice(0, limit);
  const multi = hasMultiValues(defs) ? await loadMulti(tx, page.map((r) => r.id as Id)) : new Map<Id, Map<Id, Id[]>>();
  const last = page[page.length - 1];
  const loaded = page.map((r) => mapRecord(defs, r, multi.get(r.id as Id)));
  await maskComputed(tx, cc.scope, defs, loaded);
  let nextCursor = raw.length > limit && last ? signCursor(binding, comps.map((_, i) => last[`_k${i}`] ?? null)) : null;
  // Leave room for encryption and URL encoding within the public reader's 8k limit.
  if (cc.scope.public && nextCursor && nextCursor.length > 3000) nextCursor = `anchor.${signCursor(binding, [last!.id])}`;
  return {
    rows: await maskHiddenParents(tx, cc.scope, loaded.map((l) => l.row)),
    nextCursor,
  };
}

export const listUpTo = (tx: Tx, actor: Actor, q: Omit<ListQuery, "limit">, cap: number): Promise<ListResult> =>
  listRecords(tx, actor, { ...q, limit: cap }, cap);

/**
 * EVERY match in order, up to `max`, and how many match in all: "select all" means the query, not the rows
 * on screen. An unreadable record is neither listed nor counted.
 */
export async function listRecordIds(tx: Tx, actor: Actor, q: ListQuery, max: number): Promise<{ ids: Id[]; total: number }> {
  const { cc, defs, where } = await prepare(tx, actor, q);
  const keys = (q.sort ?? []).map((s) => sortExpr(cc, s, "r"));
  const comps = components(keys);
  const order = sql.join(comps.map((c) => sql`${c.expr} ${sql.raw(c.dir.toUpperCase())}`), sql`, `);
  const raw = await rows<{ id: Id; total: string }>(tx, sql`
    SELECT r.id, count(*) OVER ()::text AS total FROM ${ident(defs.tableName)} r ${sortJoins(keys)}
    WHERE ${where} ORDER BY ${order} LIMIT ${Math.max(1, max)}`);
  const total = raw.length ? Number(raw[0]!.total) : 0;
  return { ids: raw.map((r) => r.id), total };
}

/**
 * One single-valued, non-link operand. Keys are in API form (status as stage key); the missing group's key
 * is null. Counts only readable records.
 */
export async function groupCounts(tx: Tx, actor: Actor, q: ListQuery, groupBy: Operand): Promise<Array<{ key: unknown; count: number }>> {
  const { cc, defs, where } = await prepare(tx, actor, q);
  const info = resolveOperand(defs, groupBy, cc);
  const f = info.field;
  if (f && (!f.columnName || info.kind === "daterange" || info.kind === "json"))
    throw cantGroup(f);
  // The raw value, not the normalised text, so labels read as typed.
  const raw0 = f && isComputed(f) ? computedValueExpr(cc, f, "r") : f ? sql`r.${sql.identifier(f.columnName!)}` : info.expr("r");
  const keyExpr = info.kind === "date" || info.kind === "number" || info.kind === "integer" ? sql`${raw0}::text` : raw0;
  const raw = await rows<{ key: unknown; count: string }>(tx, sql`
    SELECT ${keyExpr} AS key, count(*)::text AS count FROM ${ident(defs.tableName)} r
    WHERE ${where} GROUP BY 1 ORDER BY 1 NULLS LAST`);
  const asKey = (k: unknown) => (k !== null && (info.kind === "number" || info.kind === "integer") ? Number(k) : k);
  return raw.map((r) => ({ key: f ? toApi(defs, f, asKey(r.key)) : asKey(r.key), count: Number(r.count) }));
}

/** Over exactly the rows groupCounts counts. `value` is null for a group whose values are all empty. */
export async function groupAggregates(
  tx: Tx, actor: Actor, q: ListQuery, groupBy: Operand, measure: { agg: "sum" | "avg" | "min" | "max"; field: string },
): Promise<Array<{ key: unknown; count: number; value: number | null }>> {
  const { cc, defs, where } = await prepare(tx, actor, q);
  const info = resolveOperand(defs, groupBy, cc);
  const f = info.field;
  if (f && (!f.columnName || info.kind === "daterange" || info.kind === "json"))
    throw cantGroup(f);
  const m = resolveOperand(defs, { field: measure.field }, cc);
  if (!m.field?.columnName || (m.kind !== "number" && m.kind !== "integer"))
    throw new DomainError("validation", "Only a number field can be added up.");
  // Only through the masked expression: a hidden value is NULL here too.
  const raw0 = f && isComputed(f) ? computedValueExpr(cc, f, "r") : f ? sql`r.${sql.identifier(f.columnName!)}` : info.expr("r");
  const measured = isComputed(m.field) ? computedValueExpr(cc, m.field, "r") : sql`r.${sql.identifier(m.field.columnName)}`;
  const keyExpr = info.kind === "date" || info.kind === "number" || info.kind === "integer" ? sql`${raw0}::text` : raw0;
  const agg = sql.raw(measure.agg);
  const raw = await rows<{ key: unknown; count: string; value: string | null }>(tx, sql`
    SELECT ${keyExpr} AS key, count(*)::text AS count, ${agg}(${measured})::text AS value
    FROM ${ident(defs.tableName)} r WHERE ${where} GROUP BY 1 ORDER BY 1 NULLS LAST`);
  const asKey = (k: unknown) => (k !== null && (info.kind === "number" || info.kind === "integer") ? Number(k) : k);
  return raw.map((r) => ({
    key: f ? toApi(defs, f, asKey(r.key)) : asKey(r.key), count: Number(r.count), value: r.value === null ? null : Number(r.value),
  }));
}

/**
 * Over exactly the rows groupCounts counts, with its keys; a computed measure goes through the masked
 * expression. Fields that don't fit are skipped rather than refused: a summary is decoration on a table.
 */
export interface GroupSummary {
  key: unknown;
  count: number;
  sums: Record<string, number | null>;
  spans: Record<string, { min: string | null; max: string | null }>;
  stages: Array<{ stage: string | null; count: number }> | null;
  /** `<field>:<avg|min|max|count>` to the figure (count = records holding a value). */
  stats?: Record<string, number | string | null>;
  /** Per status/select/checkbox field, how the group splits across its values (API form). */
  splits?: Record<string, Array<{ value: unknown; count: number }>>;
}

export async function groupSummaries(
  tx: Tx, actor: Actor, q: ListQuery, groupBy: Operand,
  want: { sum?: string[]; span?: string[]; distribution?: string | null; stats?: Array<{ key: string; agg: "avg" | "min" | "max" | "count" }>; splits?: string[] } = {},
): Promise<GroupSummary[]> {
  const { cc, defs, where } = await prepare(tx, actor, q);
  const info = resolveOperand(defs, groupBy, cc);
  const f = info.field;
  if (f && (!f.columnName || info.kind === "daterange" || info.kind === "json"))
    throw cantGroup(f);
  const raw0 = f && isComputed(f) ? computedValueExpr(cc, f, "r") : f ? sql`r.${sql.identifier(f.columnName!)}` : info.expr("r");
  const keyExpr = info.kind === "date" || info.kind === "number" || info.kind === "integer" ? sql`${raw0}::text` : raw0;
  // A field hidden from the reader is skipped like any that doesn't fit.
  const valueOf = (key: string) => {
    const fd = defs.fields.find((x) => x.key === key && !x.archivedAt && !cc.scope.rules.hidden.has(x.id));
    if (!fd?.columnName) return null;
    return { fd, kind: resolveOperand(defs, { field: key }, cc).kind, expr: isComputed(fd) ? computedValueExpr(cc, fd, "r") : sql`r.${sql.identifier(fd.columnName)}` };
  };
  const sums = (want.sum ?? []).map(valueOf).filter((v): v is NonNullable<typeof v> => !!v && (v.kind === "number" || v.kind === "integer"));
  const spans = (want.span ?? []).map(valueOf).filter((v): v is NonNullable<typeof v> => !!v && (v.kind === "date" || v.kind === "datetime"));
  const cols: SQL[] = [sql`${keyExpr} AS key`, sql`count(*)::text AS count`];
  sums.forEach((s, i) => cols.push(sql`sum(${s.expr})::text AS ${sql.identifier(`s${i}`)}`));
  spans.forEach((s, i) => cols.push(sql`min(${s.expr})::text AS ${sql.identifier(`a${i}`)}`, sql`max(${s.expr})::text AS ${sql.identifier(`b${i}`)}`));
  const stats = (want.stats ?? []).flatMap((w) => {
    const v = valueOf(w.key);
    if (!v) return [];
    const numeric = v.kind === "number" || v.kind === "integer";
    if (w.agg === "avg" && !numeric) return [];
    if ((w.agg === "min" || w.agg === "max") && !numeric && v.kind !== "date" && v.kind !== "datetime") return [];
    return [{ ...w, v, numeric }];
  });
  stats.forEach((w, i) => cols.push(w.agg === "count" ? sql`count(${w.v.expr})::text AS ${sql.identifier(`c${i}`)}` : sql`${sql.raw(w.agg)}(${w.v.expr})::text AS ${sql.identifier(`c${i}`)}`));
  const raw = await rows<Record<string, string | null> & { key: unknown }>(tx, sql`
    SELECT ${sql.join(cols, sql`, `)} FROM ${ident(defs.tableName)} r WHERE ${where} GROUP BY 1 ORDER BY 1 NULLS LAST`);
  const asKey = (k: unknown) => (k !== null && (info.kind === "number" || info.kind === "integer") ? Number(k) : k);
  const keyOf = (k: unknown) => (f ? toApi(defs, f, asKey(k)) : asKey(k));
  const splits = new Map<string, Map<string, Array<{ value: unknown; count: number }>>>();
  const sfds: FieldDef[] = [];
  for (const k of want.splits ?? []) {
    const sfd = defs.fields.find((x) => x.key === k && !x.archivedAt && x.columnName && ["status", "select", "checkbox"].includes(x.type) && !cc.scope.rules.hidden.has(x.id));
    if (sfd && !sfds.includes(sfd)) sfds.push(sfd);
  }
  const sf = want.distribution ? defs.fields.find((x) => x.key === want.distribution && x.type === "status" && !x.archivedAt && x.columnName && !cc.scope.rules.hidden.has(x.id)) : undefined;
  // One more grouping set of the same pass, not a scan of its own.
  const passed = sf && !sfds.includes(sf) ? [...sfds, sf] : sfds;
  const counted = new Map<FieldDef, Map<string, Array<{ value: unknown; count: number }>>>();
  if (passed.length) {
    // Every split in ONE pass (grouping sets): a view may ask for a split on every dropdown of a wide type.
    const vs = passed.map((_, i) => sql.identifier(`v${i}`));
    const d = await rows<Record<string, unknown> & { key: unknown; count: string }>(tx, sql`
      SELECT x.key, ${sql.join(vs.map((v, i) => sql`x.${v}, GROUPING(x.${v}) AS ${sql.identifier(`g${i}`)}`), sql`, `)}, count(*)::text AS count
      FROM (SELECT ${keyExpr} AS key, ${sql.join(passed.map((sfd, i) => sql`r.${sql.identifier(sfd.columnName!)} AS ${vs[i]}`), sql`, `)}
            FROM ${ident(defs.tableName)} r WHERE ${where}) x
      GROUP BY GROUPING SETS (${sql.join(vs.map((v) => sql`(x.key, x.${v})`), sql`, `)})`);
    for (const [i, sfd] of passed.entries()) {
      const byGroup = new Map<string, Array<{ value: unknown; count: number }>>();
      for (const r of d) {
        if (Number(r[`g${i}`]) !== 0) continue;
        const g = JSON.stringify(keyOf(r.key) ?? null);
        const list = byGroup.get(g) ?? [];
        list.push({ value: toApi(defs, sfd, r[`v${i}`]), count: Number(r.count) });
        byGroup.set(g, list);
      }
      counted.set(sfd, byGroup);
    }
    for (const sfd of sfds) splits.set(sfd.key, counted.get(sfd)!);
  }

  let dist: Map<string, Array<{ stage: string | null; count: number }>> | null = null;
  if (sf) {
    dist = new Map([...counted.get(sf)!].map(([k, list]) => [k, list.map((x) => ({ stage: x.value as string | null, count: x.count }))]));
    const order = new Map((defs.stages.get(sf.id) ?? []).map((s) => [s.key, s.position]));
    for (const list of dist.values()) list.sort((a, b) => (order.get(a.stage ?? "") ?? 1e9) - (order.get(b.stage ?? "") ?? 1e9));
  }

  return raw.map((r) => {
    const key = keyOf(r.key);
    return {
      key, count: Number(r.count),
      sums: Object.fromEntries(sums.map((s, i) => [s.fd.key, r[`s${i}`] === null ? null : Number(r[`s${i}`])])),
      spans: Object.fromEntries(spans.map((s, i) => [s.fd.key, { min: r[`a${i}`] ?? null, max: r[`b${i}`] ?? null }])),
      stages: dist ? dist.get(JSON.stringify(key ?? null)) ?? [] : null,
      ...(stats.length ? { stats: Object.fromEntries(stats.map((w, i) => {
        const x = r[`c${i}`];
        return [`${w.key}:${w.agg}`, x === null || x === undefined ? null : w.agg === "count" || w.numeric ? Number(x) : x];
      })) } : {}),
      ...(splits.size ? { splits: Object.fromEntries([...splits].map(([k, m]) => [k, m.get(JSON.stringify(key ?? null)) ?? []])) } : {}),
    };
  });
}
