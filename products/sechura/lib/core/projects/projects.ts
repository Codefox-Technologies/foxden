import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { onLiveBoard, recordReadPredicate } from "@/lib/access/predicate";
import { listClientAccounts, mayListClientAccounts } from "@/lib/clients/accounts";
import { addDays } from "@/lib/core/capacity/time";
import { one, rows, type Tx } from "@/lib/db/tx";
import { ident } from "../ddl/manager";
import { reachableTypes } from "../inbox/readable";
import { dueDay, dueExpr } from "../mywork/my-work";
import { todayIn } from "../query/list";
import { rolesOf } from "../roles";
import { loadTypeDefs } from "../defs";
import type { BoardRow, FieldDef, Id, ObjectTypeDef } from "../types";
import { listViews } from "../views/commands";

/**
 * Reads a type's roles (lib/core/roles.ts) for its date, status and people, under the same
 * recordReadPredicate as a list, and never through a field a rule hides. One query over all the types, so
 * a type per project stays at one round trip.
 */
export interface Project {
  boardId: Id; key: string; name: string; lead: string | null; client: string | null;
  /** Cancelled and archived tasks don't count. */
  total: number; done: number;
  /** Open tasks past their date. */
  late: number;
  start: string | null; end: string | null;
  /** The open task to look at: the longest late, else the next one due. */
  next: string | null;
  state: "late" | "open" | "undated" | "done" | "empty";
}

const uuids = (ids: readonly Id[]) => sql`ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]`;

async function clock(tx: Tx, actor: Actor): Promise<{ tz: string; today: string }> {
  const ws = await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${actor.principal.workspaceId}`);
  const tz = ws?.timezone ?? "Europe/London";
  return { tz, today: todayIn(tz) };
}

/** Done or cancelled by the status that date is tracked against. */
function progress(d: ObjectTypeDef, scope: AccessScope, tz: string): { due: SQL; tracked: boolean; done: SQL; cancelled: SQL } {
  const { field, status } = rolesOf(d, scope.rules.hidden).deadline;
  const is = (category: "done" | "cancelled") => {
    const ids = (status ? d.stages.get(status.id) ?? [] : []).filter((s) => s.category === category).map((s) => s.id);
    return ids.length ? sql`COALESCE(r.${ident(status!.columnName!)} = ANY(${uuids(ids)}), false)` : sql`false`;
  };
  return { due: dueExpr(field ?? undefined, tz), tracked: !!status, done: is("done"), cancelled: is("cancelled") };
}

const ORDER: Record<Project["state"], number> = { late: 0, open: 1, undated: 2, empty: 3, done: 4 };

function tasksOf(scope: AccessScope, d: ObjectTypeDef, ids: readonly Id[], tz: string, phase: SQL = sql`NULL::uuid`): SQL {
  const p = progress(d, scope, tz);
  // A type with no status can't say a thing is finished, so nothing on it is late either.
  return sql`
    SELECT r.board_id, r.title, r.client_account_id, r.created_at AS made, ${phase} AS phase,
           ${p.due} AS due, ${p.done} AS done, ${p.tracked} AS tracked
    FROM ${ident(d.tableName)} r
    WHERE r.archived_at IS NULL AND r.board_id = ANY(${uuids(ids)}) AND ${recordReadPredicate(scope, d, "r")} AND NOT ${p.cancelled}`;
}

// No DISTINCT, no ordered aggregate, so a hundred thousand tasks are counted in one pass.
const counts = (today: string, tz: string) => sql`
  count(*)::int AS total, count(*) FILTER (WHERE done)::int AS done,
  count(*) FILTER (WHERE tracked AND NOT done AND due < ${today})::int AS late,
  LEAST(min(due COLLATE "C"), (min(made) AT TIME ZONE ${tz})::date::text) AS start, min(due COLLATE "C") AS first, max(due COLLATE "C") AS "end",
  CASE WHEN min(client_account_id::text COLLATE "C") = max(client_account_id::text COLLATE "C") THEN min(client_account_id::text COLLATE "C") END AS client`;
interface Counts { total: number; done: number; late: number; start: string | null; first: string | null; end: string | null; client: Id | null }

const stateOf = (total: number, done: number, late: number, end: string | null): Project["state"] =>
  !total ? "empty" : done === total ? "done" : late ? "late" : end ? "open" : "undated";

async function whose(tx: Tx, actor: Actor, boards: readonly BoardRow[]) {
  const leads = new Map((await rows<{ id: Id; name: string }>(tx, sql`
    SELECT id, name FROM principal WHERE id = ANY(${uuids([...new Set(boards.map((b) => b.ownerId))])})`)).map((p) => [p.id, p.name]));
  const clients = new Map(mayListClientAccounts(actor) ? (await listClientAccounts(tx, actor)).map((a) => [a.id, a.name]) : []);
  return (b: BoardRow, f: Counts | undefined) => {
    // The board's own client, else the one client all its records belong to.
    const client = b.clientAccountId ?? f?.client;
    return { lead: leads.get(b.ownerId) ?? null, client: (client && clients.get(client)) || null };
  };
}

export async function listProjects(tx: Tx, actor: Actor): Promise<{ today: string; projects: Project[] }> {
  const scope = await loadAccessScope(tx, actor);
  const { tz, today } = await clock(tx, actor);
  const boards = [...scope.boards.values()].filter((b) => scope.grants.has(b.id) && !b.archivedAt);
  if (!boards.length) return { today, projects: [] };

  const parts = (await reachableTypes(tx, scope)).flatMap((d) => {
    const ids = boards.filter((b) => b.objectTypeId === d.id).map((b) => b.id);
    return ids.length ? [tasksOf(scope, d, ids, tz)] : [];
  });
  const found = parts.length ? await rows<Counts & { board_id: Id; next: string | null }>(tx, sql`
    SELECT board_id, ${counts(today, tz)},
           substr(min((due || title) COLLATE "C") FILTER (WHERE tracked AND NOT done), 11) AS next
    FROM (${sql.join(parts, sql` UNION ALL `)}) t GROUP BY board_id`) : [];
  const by = new Map(found.map((f) => [f.board_id, f]));
  const of = await whose(tx, actor, boards);

  const projects = boards.map((b): Project => {
    const f = by.get(b.id);
    const total = f?.total ?? 0, done = f?.done ?? 0, late = f?.late ?? 0;
    return {
      boardId: b.id, key: b.key, name: b.name, ...of(b, f),
      total, done, late, start: f?.end ? f.start : null, end: f?.end ?? null, next: f?.next ?? null,
      state: stateOf(total, done, late, f?.end ?? null),
    };
  });
  projects.sort((a, b) => ORDER[a.state] - ORDER[b.state] || (a.end ?? "").localeCompare(b.end ?? "") || a.name.localeCompare(b.name, "en-GB"));
  return { today, projects };
}

export interface Phase { id: Id; name: string; start: string | null; end: string | null; /** The share done, 0 to 1. */ done: number; late: boolean }
export type BoardProject = Pick<Project, "lead" | "client" | "total" | "late" | "end" | "state"> & { today: string; phases: Phase[] };

/** The dropdown the board's first shared table is grouped by, when the reader may see it. */
async function phaseField(tx: Tx, actor: Actor, scope: AccessScope, board: BoardRow, d: ObjectTypeDef): Promise<FieldDef | undefined> {
  const group = (await listViews(tx, actor, board.id)).find((v) => !v.personal && v.kind === "table")?.definition.groupBy;
  if (!group || !("field" in group)) return undefined;
  return d.fields.find((f) => f.key === group.field && f.type === "select" && f.columnName && !f.archivedAt && !scope.rules.hidden.has(f.id));
}

/**
 * A phase runs from the end of the one before it, or from its own earliest date when it is the first.
 * Where the two overlap it starts at its own, so late work is never drawn in the future.
 */
function phasesOf(field: FieldDef, found: Array<Counts & { phase: Id | null }>): Phase[] {
  const by = new Map(found.map((f) => [f.phase, f]));
  let after: string | null = null;
  const phases = (field.options.choices ?? []).flatMap((c): Phase[] => {
    const f = by.get(c.id);
    if (!f) return [];
    const start: string | null = !f.end ? null : !after ? f.start : after < f.first! ? addDays(after, 1) : f.first;
    after = f.end ?? after;
    return [{ id: c.id, name: c.label, start, end: f.end, done: f.done / f.total, late: f.late > 0 }];
  });
  // One phase, or none with a date, would only repeat the line under the board's name.
  return phases.length > 1 && phases.some((p) => p.end) ? phases : [];
}

export async function readProject(tx: Tx, actor: Actor, board: BoardRow): Promise<BoardProject> {
  const scope = await loadAccessScope(tx, actor);
  const { tz, today } = await clock(tx, actor);
  const d = await loadTypeDefs(tx, board.objectTypeId);
  const field = await phaseField(tx, actor, scope, board, d);
  const found = await rows<Counts & { phase: Id | null; whole: number }>(tx, sql`
    SELECT phase, GROUPING(phase) AS whole, ${counts(today, tz)}
    FROM (${tasksOf(scope, d, [board.id], tz, field && sql`r.${ident(field.columnName!)}`)}) t GROUP BY GROUPING SETS ((), (phase))`);
  const all = found.find((f) => f.whole === 1)!;
  return {
    today, ...(await whose(tx, actor, [board]))(board, all),
    total: all.total, late: all.late, end: all.end, state: stateOf(all.total, all.done, all.late, all.end),
    phases: field ? phasesOf(field, found.filter((f) => f.whole === 0)) : [],
  };
}

export interface PersonTask { recordId: Id; displayId: string; title: string; boardName: string | null; due: string | null }
/** `id` is null for the work that names nobody. */
export interface PersonWork { id: Id | null; name: string | null; open: number; late: number; tasks: PersonTask[] }

export const PER_PERSON = 5;
export const ONE_PERSON = 300;
/** Stands for "nobody" while the rows are joined: no person has the nil id. */
const NOBODY = "00000000-0000-0000-0000-000000000000";

/**
 * Late first, then the most open; what names nobody at the end. Only work the reader can see. `only` is
 * one person's, longer.
 */
export async function workByPerson(tx: Tx, actor: Actor, only?: Id): Promise<{ today: string; people: PersonWork[] }> {
  const scope = await loadAccessScope(tx, actor);
  const { tz, today } = await clock(tx, actor);
  // Per type: its open tasks (`o`), who is named on each (`named`; NOBODY for none) and where its titles
  // are.
  const open: SQL[] = [], named: SQL[] = [], titles: SQL[] = [];
  for (const [i, d] of (await reachableTypes(tx, scope)).entries()) {
    const roles = rolesOf(d, scope.rules.hidden);
    const people = roles.myWorkPeople;
    const p = progress(d, scope, tz);
    if (!people.length || !p.tracked) continue;
    // With a person field hidden from the reader, "nobody" would be a guess about what they can't see.
    const nobody = !only && people.length === rolesOf(d).myWorkPeople.length;
    const single = people.filter((f) => f.type === "person"), many = people.filter((f) => f.type !== "person");
    const o = sql.identifier(`o${i}`);
    const col = (n: number) => sql`o.${sql.identifier(`p${n}`)}`;
    /** Not named already by one of the first `n` person columns. */
    const fresh = (who: SQL, n: number) => single.slice(0, n).map((_, j) => sql`AND ${who} IS DISTINCT FROM ${col(j)}`);
    const isOnly = (who: SQL) => (only ? sql`AND ${who} = ${only}::uuid` : sql``);
    const unnamed = nobody ? sql.join([sql`true`, ...single.map((_, j) => sql`${col(j)} IS NULL`)], sql` AND `) : sql`false`;
    open.push(sql`${o} AS MATERIALIZED (
      SELECT r.id, COALESCE(${dueDay(roles.deadline.field ?? undefined, tz)}, 'infinity') AS due${sql.join(single.map((f, j) => sql`, r.${ident(f.columnName!)} AS ${sql.identifier(`p${j}`)}`), sql``)}
      FROM ${ident(d.tableName)} r
      WHERE r.archived_at IS NULL AND ${recordReadPredicate(scope, d, "r")} AND ${onLiveBoard(scope, "r")} AND NOT ${p.done} AND NOT ${p.cancelled})`);
    single.forEach((_, n) => named.push(sql`
      SELECT o.id, o.due, ${col(n)} AS who FROM ${o} o WHERE ${col(n)} IS NOT NULL ${sql.join(fresh(col(n), n), sql` `)} ${isOnly(col(n))}`));
    if (many.length) named.push(sql`
      SELECT o.id, o.due, COALESCE(m.value, ${NOBODY}::uuid) FROM ${o} o
      LEFT JOIN ${many.length === 1 ? sql`record_multi m ON m.field_id = ${many[0]!.id}::uuid AND`
        : sql`(SELECT DISTINCT record_id, value FROM record_multi WHERE field_id = ANY(${uuids(many.map((f) => f.id))})) m ON`} m.record_id = o.id
      WHERE CASE WHEN m.value IS NULL THEN ${unnamed} ELSE true ${sql.join(fresh(sql`m.value`, single.length), sql` `)} ${isOnly(sql`m.value`)} END`);
    else if (nobody) named.push(sql`SELECT o.id, o.due, ${NOBODY}::uuid FROM ${o} o WHERE ${unnamed}`);
    titles.push(sql`SELECT ${d.numberPrefix}::text || '-' || r.number AS display_id, r.title, r.board_id FROM ${ident(d.tableName)} r WHERE r.id = n.id`);
  }
  if (!open.length) return { today, people: [] };
  const top = only ? ONE_PERSON : PER_PERSON;
  // Counted by day first, so only the days that hold somebody's first few tasks are put in order: sorting
  // every task with its title took seconds on a hundred thousand records.
  const found = await rows<{ id: Id; display_id: string; title: string; board_id: Id; due: string | null; who: Id | null; name: string | null; open: number; late: number }>(tx, sql`
    WITH ${sql.join(open, sql`, `)},
    u AS MATERIALIZED (${sql.join(named, sql` UNION ALL `)}),
    c AS (SELECT who, sum(c)::int AS open, COALESCE(sum(c) FILTER (WHERE due < ${today}::date), 0)::int AS late, max(due) FILTER (WHERE before < ${top}) AS until
          FROM (SELECT who, due, c, sum(c) OVER (PARTITION BY who ORDER BY due) - c AS before
                FROM (SELECT who, due, count(*) AS c FROM u GROUP BY who, due) d) b GROUP BY who),
    n AS (SELECT u.id, u.who, u.due, c.open, c.late, row_number() OVER (PARTITION BY u.who ORDER BY u.due, u.id) AS n
          FROM c JOIN u ON u.who = c.who AND u.due <= c.until)
    SELECT n.id, t.display_id, t.title, t.board_id, NULLIF(n.due, 'infinity')::text AS due, NULLIF(n.who, ${NOBODY}::uuid) AS who, p.name, n.open, n.late
    FROM n CROSS JOIN LATERAL (${sql.join(titles, sql` UNION ALL `)} LIMIT 1) t LEFT JOIN principal p ON p.id = n.who
    WHERE n.n <= ${top}
    ORDER BY n.who = ${NOBODY}::uuid, n.late DESC, n.open DESC, p.name, n.who, n.n`);
  const people = new Map<Id | null, PersonWork>();
  for (const f of found) {
    const person = people.get(f.who) ?? { id: f.who, name: f.name, open: f.open, late: f.late, tasks: [] };
    // On a board they don't hold, the record is theirs to read; the board's name is not.
    person.tasks.push({ recordId: f.id, displayId: f.display_id, title: f.title, due: f.due, boardName: scope.grants.has(f.board_id) ? scope.boards.get(f.board_id)?.name ?? null : null });
    people.set(f.who, person);
  }
  return { today, people: [...people.values()] };
}
