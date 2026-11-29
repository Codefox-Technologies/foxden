import "server-only";
import { and, desc, eq, getTableColumns, gt, inArray, like, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { cursorKey, keysetPage, type PageAt } from "@/lib/keyset";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { DbOrTx } from "@/db/client";
import { appIdentities, identities, mcpCallEvents, mcpFailureNotes } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { CATEGORY_VERBS, TOOL_CATEGORIES, type ToolCategory } from "@/lib/tool-categories";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { prefixFor } from "@/suite-mcp/names";
import { GATEWAY_APP, resolveCallers, type CallerIdentity } from "./service";

/**
 * What the Assistants pages read beyond the raw list of calls: who is using the tools, what kind of tools, and the
 * failures, grouped so each kind can be looked at once, noted and fixed (product owner).
 *
 * Everything here reads `mcp_call_events` (who, which tool, how it ended, when, how many bytes) and never more: the
 * table holds no arguments or answers by rule (migration 0011), so the "context" of a failure is the calls around
 * it, the tool's own record and the same error elsewhere, never what was said. What a person learned from it is
 * theirs to write, in `mcp_failure_notes`.
 */

type Db = NodePgDatabase<Record<string, unknown>>;

/** The windows the pages offer, in hours. */
export const PERIODS = { "24h": 24, "7d": 24 * 7, "30d": 24 * 30 } as const;
export type Period = keyof typeof PERIODS;
export const isPeriod = (value: unknown): value is Period => typeof value === "string" && value in PERIODS;

export interface CallFilters {
  app?: AppId;
  /** An Admin identity id: every call that person made, in Admin and in each product they are linked in. */
  person?: string;
  /** A raw ref as one product knows the caller, for a caller Admin cannot name. */
  identityRef?: string;
  tool?: string;
  category?: ToolCategory;
  status?: "succeeded" | "failed" | "refused";
  /** How far back, in hours. Absent is all time. */
  sinceHours?: number;
}

const word = (n: 1 | 2) => sql`split_part(lower(${mcpCallEvents.tool}), '_', ${sql.raw(String(n))})`;
/**
 * Written as literals, not parameters: the same expression appears in a select and its group by, which Postgres
 * matches only when the two are identical text. Every verb is `[a-z]+` (`tool-categories.test.ts`), so nothing here
 * needs quoting beyond the quotes.
 */
const literal = (word: string) => {
  if (!/^[a-z]+$/.test(word)) throw new Error(`not a verb: ${word}`);
  return sql.raw(`'${word}'`);
};
const verbList = (verbs: readonly string[]) => sql.join(verbs.map(literal), sql`, `);

/**
 * `toolCategory` (`lib/tool-categories.ts`) as SQL: the first word decides when it is a verb, the second otherwise.
 * The gateway's own `foxden_call` and `foxden_batch` run other tools (the pre-rename `codefox_*` spelling of a stored row included).
 */
export function categorySql(): SQL<ToolCategory> {
  const first = TOOL_CATEGORIES.map((category) => sql`when ${word(1)} in (${verbList(CATEGORY_VERBS[category])}) then ${literal(category)}`);
  const second = TOOL_CATEGORIES.map((category) => sql`when ${word(2)} in (${verbList(CATEGORY_VERBS[category])}) then ${literal(category)}`);
  return sql<ToolCategory>`(case when ${word(1)} in ('foxden', 'codefox') and ${word(2)} in ('call', 'batch') then 'run' ${sql.join(first, sql` `)} ${sql.join(second, sql` `)} else 'other' end)`;
}

/** Where one Admin identity shows up in the calls table: its own id in Admin, its product user id in each product. */
export async function personRefs(db: Db, identityId: string): Promise<{ app: string; ref: string }[]> {
  const linked = await db
    .select({ app: appIdentities.app, ref: appIdentities.externalUserId })
    .from(appIdentities)
    .where(eq(appIdentities.identityId, identityId));
  return [{ app: "management", ref: identityId }, ...linked];
}

/**
 * One app's calls: its own rows, and for a product the gateway's rows of its tools too (Admin's, under the gateway's
 * `<prefix>_<tool>` name), the rows `callApp` shows under that product. Admin's filter keeps every Admin row, so a
 * caller known only by their Admin id still finds all their calls.
 */
export function appCondition(app: AppId): SQL {
  const prefix = app === GATEWAY_APP ? null : prefixFor(app);
  if (!prefix) return eq(mcpCallEvents.app, app);
  // `_` is a LIKE wildcard: escaped, so `fennec_%` cannot match `fennecx…`.
  return or(eq(mcpCallEvents.app, app), and(eq(mcpCallEvents.app, GATEWAY_APP), like(mcpCallEvents.tool, `${prefix}\\_%`)))!;
}

/** The filters as conditions on `mcp_call_events`. */
export async function callConditions(db: Db, q: CallFilters): Promise<SQL[]> {
  const conditions: SQL[] = [];
  if (q.app) conditions.push(appCondition(q.app));
  if (q.identityRef) conditions.push(eq(mcpCallEvents.identityRef, q.identityRef));
  if (q.tool) conditions.push(eq(mcpCallEvents.tool, q.tool));
  if (q.status) conditions.push(eq(mcpCallEvents.status, q.status));
  if (q.category) conditions.push(sql`${categorySql()} = ${q.category}`);
  if (q.sinceHours) conditions.push(sql`${mcpCallEvents.startedAt} > now() - (${q.sinceHours}::int * interval '1 hour')`);
  if (q.person) {
    const refs = await personRefs(db, q.person);
    conditions.push(or(...refs.map(({ app, ref }) => and(eq(mcpCallEvents.app, app as AppId), eq(mcpCallEvents.identityRef, ref))))!);
  }
  return conditions;
}

/** One page of calls under the filters, newest first (`lib/keyset.ts`). */
export async function pageCalls(db: Db, q: CallFilters, at: PageAt) {
  const conditions = await callConditions(db, q);
  return keysetPage({ column: mcpCallEvents.startedAt, id: mcpCallEvents.id, at }, (window) =>
    db
      .select({ ...getTableColumns(mcpCallEvents), cursorKey: cursorKey(mcpCallEvents.startedAt) })
      .from(mcpCallEvents)
      .where(and(...conditions, window.where))
      .orderBy(...window.orderBy)
      .limit(window.limit));
}

const total = sql<number>`count(*)::int`;
const failed = sql<number>`(count(*) filter (where ${mcpCallEvents.status} = 'failed'))::int`;
const refused = sql<number>`(count(*) filter (where ${mcpCallEvents.status} = 'refused'))::int`;

export interface CallTotals {
  total: number;
  failed: number;
  refused: number;
}

/** Per tool, under the filters. */
export async function toolCounts(db: Db, q: CallFilters) {
  const where = and(...(await callConditions(db, q)));
  return db
    .select({ app: mcpCallEvents.app, tool: mcpCallEvents.tool, total, failed, refused })
    .from(mcpCallEvents)
    .where(where)
    .groupBy(mcpCallEvents.app, mcpCallEvents.tool)
    .orderBy(desc(total), mcpCallEvents.tool);
}

/** Per category, under the filters (except the category itself, so every category stays choosable). */
export async function categoryCounts(db: Db, q: CallFilters): Promise<(CallTotals & { category: ToolCategory })[]> {
  const where = and(...(await callConditions(db, { ...q, category: undefined })));
  const category = categorySql();
  return db
    .select({ category, total, failed, refused })
    .from(mcpCallEvents)
    .where(where)
    .groupBy(category)
    .orderBy(desc(total));
}

export interface PersonUsage extends CallTotals {
  /** `idn_…` when Admin knows who it is, else `${app}:${ref}`. */
  key: string;
  caller: CallerIdentity | null;
  /** For a caller Admin cannot name: where it was seen and as what. */
  app: string;
  identityRef: string;
  tools: number;
  lastAt: Date;
}

/**
 * Who used the tools, under the filters, busiest first. One person's calls arrive under a different ref from each
 * product (their user id there), so they are folded into one row per Admin identity here.
 */
export async function peopleUsage(db: Db, q: CallFilters): Promise<PersonUsage[]> {
  const where = and(...(await callConditions(db, q)));
  const rows = await db
    .select({
      app: mcpCallEvents.app,
      identityRef: mcpCallEvents.identityRef,
      total,
      failed,
      refused,
      tools: sql<string[]>`array_agg(distinct ${mcpCallEvents.tool})`,
      lastAt: sql<string>`max(${mcpCallEvents.startedAt})`,
    })
    .from(mcpCallEvents)
    .where(where)
    .groupBy(mcpCallEvents.app, mcpCallEvents.identityRef);
  const callers = await resolveCallers(db, rows);
  const people = new Map<string, PersonUsage & { toolSet: Set<string> }>();
  for (const row of rows) {
    const caller = callers.get(`${row.app}:${row.identityRef}`) ?? null;
    const key = caller?.identityId ?? `${row.app}:${row.identityRef}`;
    const at = new Date(row.lastAt);
    const held = people.get(key);
    if (held) {
      held.total += row.total;
      held.failed += row.failed;
      held.refused += row.refused;
      for (const tool of row.tools) held.toolSet.add(`${row.app}:${tool}`);
      if (at > held.lastAt) held.lastAt = at;
    } else {
      people.set(key, { key, caller, app: row.app, identityRef: row.identityRef, total: row.total, failed: row.failed, refused: row.refused, tools: 0, lastAt: at, toolSet: new Set(row.tools.map((tool) => `${row.app}:${tool}`)) });
    }
  }
  return [...people.values()]
    .map(({ toolSet, ...person }) => ({ ...person, tools: toolSet.size }))
    .sort((a, b) => b.total - a.total || b.lastAt.getTime() - a.lastAt.getTime());
}

/**
 * Everyone who made a call in the last `days`, by name, for a page's person filter. A caller Admin cannot name is
 * left out here (it is still reachable from its row, by its raw ref).
 */
export async function callPeople(db: Db, days = 90): Promise<CallerIdentity[]> {
  const refs = await db
    .selectDistinct({ app: mcpCallEvents.app, identityRef: mcpCallEvents.identityRef })
    .from(mcpCallEvents)
    .where(sql`${mcpCallEvents.startedAt} > now() - (${days}::int * interval '1 day')`);
  const callers = await resolveCallers(db, refs);
  const unique = new Map<string, CallerIdentity>();
  for (const caller of callers.values()) unique.set(caller.identityId, caller);
  return [...unique.values()].sort((a, b) => (a.name ?? a.email).localeCompare(b.name ?? b.email));
}

export type NoteState = "open" | "fixed" | "expected";
export const NOTE_STATES: readonly NoteState[] = ["open", "fixed", "expected"];
export const isNoteState = (value: unknown): value is NoteState => NOTE_STATES.includes(value as NoteState);

export interface FailureNote {
  state: NoteState;
  note: string;
  updatedAt: Date;
  updatedByName: string | null;
}

export interface FailureGroup {
  app: AppId;
  tool: string;
  /** `''` when the product reported none. */
  errorCode: string;
  status: "failed" | "refused";
  count: number;
  callers: number;
  firstAt: Date;
  lastAt: Date;
  /** The newest call of the group, the one its page opens on. */
  latestId: string;
  note: FailureNote | null;
  /** Marked fixed, and failed again since. */
  cameBack: boolean;
}

/**
 * Failed and refused calls under the filters, one row per kind (product, tool, error code), most recent first, with
 * what the team noted about each. `state` narrows to the kinds whose note stands there; `open` includes the kinds
 * nobody has noted yet and the ones that came back after a fix.
 */
export async function failureGroups(db: Db, q: CallFilters, opts: { state?: NoteState; limit?: number } = {}): Promise<FailureGroup[]> {
  const status = q.status === "failed" || q.status === "refused" ? q.status : undefined;
  const where = and(...(await callConditions(db, { ...q, status })), status ? undefined : ne(mcpCallEvents.status, "succeeded"));
  const code = sql<string>`coalesce(${mcpCallEvents.errorCode}, '')`;
  const rows = await db
    .select({
      app: mcpCallEvents.app,
      tool: mcpCallEvents.tool,
      errorCode: code,
      status: sql<"failed" | "refused">`${mcpCallEvents.status}`,
      count: total,
      callers: sql<number>`count(distinct (${mcpCallEvents.app}, ${mcpCallEvents.identityRef}))::int`,
      firstAt: sql<string>`min(${mcpCallEvents.startedAt})`,
      lastAt: sql<string>`max(${mcpCallEvents.startedAt})`,
      latestId: sql<string>`(array_agg(${mcpCallEvents.id} order by ${mcpCallEvents.startedAt} desc))[1]`,
    })
    .from(mcpCallEvents)
    .where(where)
    .groupBy(mcpCallEvents.app, mcpCallEvents.tool, code, mcpCallEvents.status)
    .orderBy(desc(sql`max(${mcpCallEvents.startedAt})`))
    .limit(opts.limit ?? 200);
  const notes = await notesFor(db, rows);
  const groups = rows.map((row): FailureGroup => {
    const note = notes.get(noteKey(row)) ?? null;
    const lastAt = new Date(row.lastAt);
    return {
      ...row,
      app: row.app as AppId,
      firstAt: new Date(row.firstAt),
      lastAt,
      note,
      cameBack: note?.state === "fixed" && lastAt > note.updatedAt,
    };
  });
  if (!opts.state) return groups;
  return groups.filter((group) => standing(group) === opts.state);
}

/** Where a kind of failure stands: its note's state, except that a fix it outlived is open again. */
export function standing(group: Pick<FailureGroup, "note" | "cameBack">): NoteState {
  if (!group.note || group.cameBack) return "open";
  return group.note.state;
}

const noteKey = (row: { app: string; tool: string; errorCode: string }) => `${row.app}\u0000${row.tool}\u0000${row.errorCode}`;

async function notesFor(db: Db, rows: readonly { app: string; tool: string; errorCode: string }[]): Promise<Map<string, FailureNote>> {
  const found = new Map<string, FailureNote>();
  if (rows.length === 0) return found;
  const tools = [...new Set(rows.map((row) => row.tool))];
  const stored = await db
    .select({
      app: mcpFailureNotes.app,
      tool: mcpFailureNotes.tool,
      errorCode: mcpFailureNotes.errorCode,
      state: mcpFailureNotes.state,
      note: mcpFailureNotes.note,
      updatedAt: mcpFailureNotes.updatedAt,
      updatedByName: sql<string | null>`coalesce(${identities.name}, ${identities.email})`,
    })
    .from(mcpFailureNotes)
    .leftJoin(identities, eq(identities.id, mcpFailureNotes.updatedBy))
    .where(inArray(mcpFailureNotes.tool, tools));
  for (const row of stored) {
    found.set(noteKey(row), { state: isNoteState(row.state) ? row.state : "open", note: row.note, updatedAt: row.updatedAt, updatedByName: row.updatedByName });
  }
  return found;
}

export async function failureNote(db: Db, key: { app: string; tool: string; errorCode: string }): Promise<FailureNote | null> {
  return (await notesFor(db, [key])).get(noteKey(key)) ?? null;
}

export const NOTE_MAX = 2000;

/** Write what was learned about one kind of failure, and where its fix stands. Audited in the same transaction. */
export async function saveFailureNote(
  db: DbOrTx,
  input: { app: AppId; tool: string; errorCode: string; state: NoteState; note: string; actorIdentityId: string },
): Promise<void> {
  const note = input.note.trim().slice(0, NOTE_MAX);
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select({ state: mcpFailureNotes.state, note: mcpFailureNotes.note })
      .from(mcpFailureNotes)
      .where(and(eq(mcpFailureNotes.app, input.app), eq(mcpFailureNotes.tool, input.tool), eq(mcpFailureNotes.errorCode, input.errorCode)));
    const now = new Date();
    await tx
      .insert(mcpFailureNotes)
      .values({ app: input.app, tool: input.tool, errorCode: input.errorCode, state: input.state, note, updatedBy: input.actorIdentityId, updatedAt: now })
      .onConflictDoUpdate({
        target: [mcpFailureNotes.app, mcpFailureNotes.tool, mcpFailureNotes.errorCode],
        set: { state: input.state, note, updatedBy: input.actorIdentityId, updatedAt: now },
      });
    // The log carries where the fix stands, not the note's words: the note is on its own page.
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "mcp_failure_note.saved",
      entityType: "mcp_failure_note",
      entityId: `${input.app}:${input.tool}:${input.errorCode || "none"}`,
      before: before ? { state: before.state } : null,
      after: { state: input.state, noted: note.length > 0 },
    });
  });
}

export type CallRow = typeof mcpCallEvents.$inferSelect;

export async function callById(db: Db, id: string): Promise<CallRow | null> {
  const [row] = await db.select().from(mcpCallEvents).where(eq(mcpCallEvents.id, id)).limit(1);
  return row ?? null;
}

/** How far either side of a call its neighbours are looked for. */
export const CONTEXT_MINUTES = 15;

/**
 * The calls the same caller made around this one, oldest first, in every product they are linked in: what the
 * assistant was doing when it failed, and what it tried next.
 */
export async function callNeighbours(db: Db, call: CallRow, caller: CallerIdentity | undefined, limit = 30): Promise<CallRow[]> {
  const refs = caller ? await personRefs(db, caller.identityId) : [{ app: call.app, ref: call.identityRef }];
  const window = CONTEXT_MINUTES * 60_000;
  return db
    .select()
    .from(mcpCallEvents)
    .where(
      and(
        or(...refs.map(({ app, ref }) => and(eq(mcpCallEvents.app, app as AppId), eq(mcpCallEvents.identityRef, ref)))),
        gt(mcpCallEvents.startedAt, new Date(call.startedAt.getTime() - window)),
        lt(mcpCallEvents.startedAt, new Date(call.startedAt.getTime() + window)),
      ),
    )
    .orderBy(mcpCallEvents.startedAt, mcpCallEvents.id)
    .limit(limit);
}

/** The tool's own record over the last `days`: how it usually ends, and which errors it reports. */
export async function toolRecord(db: Db, app: string, tool: string, days = 30) {
  const where = and(
    eq(mcpCallEvents.app, app as AppId),
    eq(mcpCallEvents.tool, tool),
    sql`${mcpCallEvents.startedAt} > now() - (${days}::int * interval '1 day')`,
  );
  const [totals] = await db
    .select({ total, failed, refused, callers: sql<number>`count(distinct ${mcpCallEvents.identityRef})::int` })
    .from(mcpCallEvents)
    .where(where);
  const codes = await db
    .select({ errorCode: sql<string>`coalesce(${mcpCallEvents.errorCode}, '')`, status: mcpCallEvents.status, count: total, lastAt: sql<string>`max(${mcpCallEvents.startedAt})` })
    .from(mcpCallEvents)
    .where(and(where, ne(mcpCallEvents.status, "succeeded")))
    .groupBy(sql`coalesce(${mcpCallEvents.errorCode}, '')`, mcpCallEvents.status)
    .orderBy(desc(total));
  return { days, ...(totals ?? { total: 0, failed: 0, refused: 0, callers: 0 }), codes: codes.map((row) => ({ ...row, lastAt: new Date(row.lastAt) })) };
}

/** Where else the same error code turned up lately, by tool: a code that crosses tools is rarely the tool's fault. */
export async function sameErrorElsewhere(db: Db, call: CallRow, days = 30) {
  if (!call.errorCode) return [];
  return db
    .select({ app: mcpCallEvents.app, tool: mcpCallEvents.tool, count: total, lastAt: sql<string>`max(${mcpCallEvents.startedAt})` })
    .from(mcpCallEvents)
    .where(
      and(
        eq(mcpCallEvents.errorCode, call.errorCode),
        sql`${mcpCallEvents.startedAt} > now() - (${days}::int * interval '1 day')`,
        or(ne(mcpCallEvents.app, call.app), ne(mcpCallEvents.tool, call.tool)),
      ),
    )
    .groupBy(mcpCallEvents.app, mcpCallEvents.tool)
    .orderBy(desc(total))
    .limit(10);
}
