import "server-only";
import { and, desc, eq, getTableColumns, like, or, sql, type SQL } from "drizzle-orm";
import { cursorKey, keysetPage, type PageAt } from "@/lib/keyset";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { appIdentities, mcpCallEvents } from "@/db/schema";
import { CATEGORY_VERBS, TOOL_CATEGORIES, type ToolCategory } from "@/lib/tool-categories";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { prefixFor } from "@/suite-mcp/names";
import { GATEWAY_APP, resolveCallers, type CallerIdentity } from "./service";

/** `mcp_call_events` holds no arguments or answers, by rule. */

type Db = NodePgDatabase<Record<string, unknown>>;

/** In hours. */
export const PERIODS = { "24h": 24, "7d": 24 * 7, "30d": 24 * 30 } as const;
export type Period = keyof typeof PERIODS;
export const isPeriod = (value: unknown): value is Period => typeof value === "string" && value in PERIODS;

export interface CallFilters {
  app?: AppId;
  person?: string;
  /** For a caller Admin cannot name. */
  identityRef?: string;
  tool?: string;
  category?: ToolCategory;
  status?: "succeeded" | "failed" | "refused";
  /** In hours. Absent is all time. */
  sinceHours?: number;
}

const word = (n: 1 | 2) => sql`split_part(regexp_replace(lower(${mcpCallEvents.tool}), '(^|_)(?:files[.][^.]+[.]|(query)[.].*)', ${sql.raw("'\\1\\2'")}), '_', ${sql.raw(String(n))})`;
/**
 * Literals, not parameters: Postgres matches a select and its group by only when their text is identical.
 * Every verb is `[a-z]+`, so nothing here needs more quoting.
 */
const literal = (word: string) => {
  if (!/^[a-z]+$/.test(word)) throw new Error(`not a verb: ${word}`);
  return sql.raw(`'${word}'`);
};
const verbList = (verbs: readonly string[]) => sql.join(verbs.map(literal), sql`, `);

/**
 * By the verbs of `lib/tool-categories.ts`: the first word when it is a verb, the second otherwise. The
 * gateway's own `foxden_shell`, `foxden_call` and older `foxden_batch` and `codefox_*` rows run other tools.
 */
function categorySql(): SQL<ToolCategory> {
  const first = TOOL_CATEGORIES.map((category) => sql`when ${word(1)} in (${verbList(CATEGORY_VERBS[category])}) then ${literal(category)}`);
  const second = TOOL_CATEGORIES.map((category) => sql`when ${word(2)} in (${verbList(CATEGORY_VERBS[category])}) then ${literal(category)}`);
  return sql<ToolCategory>`(case when ${word(1)} in ('foxden', 'codefox') and ${word(2)} in ('shell', 'call', 'batch') then 'run' ${sql.join(first, sql` `)} ${sql.join(second, sql` `)} else 'other' end)`;
}

async function personRefs(db: Db, identityId: string): Promise<{ app: string; ref: string }[]> {
  const linked = await db
    .select({ app: appIdentities.app, ref: appIdentities.externalUserId })
    .from(appIdentities)
    .where(eq(appIdentities.identityId, identityId));
  return [{ app: "management", ref: identityId }, ...linked];
}

/**
 * For a product, also the gateway's rows of its tools (Admin's, named `<prefix>_<tool>`), which `callApp`
 * shows under that product. Admin's filter keeps every Admin row.
 */
export function appCondition(app: AppId): SQL {
  const prefix = app === GATEWAY_APP ? null : prefixFor(app);
  if (!prefix) return eq(mcpCallEvents.app, app);
  // `_` is a LIKE wildcard: escaped, so `fennec_%` cannot match `fennecx…`.
  return or(eq(mcpCallEvents.app, app), and(eq(mcpCallEvents.app, GATEWAY_APP), like(mcpCallEvents.tool, `${prefix}\\_%`)))!;
}

async function callConditions(db: Db, q: CallFilters): Promise<SQL[]> {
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

interface CallTotals {
  total: number;
  failed: number;
  refused: number;
}

export async function toolCounts(db: Db, q: CallFilters) {
  const where = and(...(await callConditions(db, q)));
  return db
    .select({ app: mcpCallEvents.app, tool: mcpCallEvents.tool, total, failed, refused })
    .from(mcpCallEvents)
    .where(where)
    .groupBy(mcpCallEvents.app, mcpCallEvents.tool)
    .orderBy(desc(total), mcpCallEvents.tool);
}

export interface PersonUsage extends CallTotals {
  /** `idn_…` when Admin knows who it is, else `${app}:${ref}`. */
  key: string;
  caller: CallerIdentity | null;
  /** For a caller Admin cannot name. */
  app: string;
  identityRef: string;
  lastAt: Date;
}

/** One person's calls carry a different ref in each product, so they are folded into one row per identity here. */
export async function peopleUsage(db: Db, q: CallFilters): Promise<PersonUsage[]> {
  const where = and(...(await callConditions(db, q)));
  const rows = await db
    .select({
      app: mcpCallEvents.app,
      identityRef: mcpCallEvents.identityRef,
      total,
      failed,
      refused,
      lastAt: sql<string>`max(${mcpCallEvents.startedAt})`,
    })
    .from(mcpCallEvents)
    .where(where)
    .groupBy(mcpCallEvents.app, mcpCallEvents.identityRef);
  const callers = await resolveCallers(db, rows);
  const people = new Map<string, PersonUsage>();
  for (const row of rows) {
    const caller = callers.get(`${row.app}:${row.identityRef}`) ?? null;
    const key = caller?.identityId ?? `${row.app}:${row.identityRef}`;
    const at = new Date(row.lastAt);
    const held = people.get(key);
    if (held) {
      held.total += row.total;
      held.failed += row.failed;
      held.refused += row.refused;
      if (at > held.lastAt) held.lastAt = at;
    } else {
      people.set(key, { key, caller, app: row.app, identityRef: row.identityRef, total: row.total, failed: row.failed, refused: row.refused, lastAt: at });
    }
  }
  return [...people.values()]
    .sort((a, b) => b.total - a.total || b.lastAt.getTime() - a.lastAt.getTime());
}

/** A caller Admin cannot name is left out; it is still reachable from its row. */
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
