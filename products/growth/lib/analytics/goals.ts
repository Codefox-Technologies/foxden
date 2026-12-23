import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { utcStart } from "@/lib/db/utc";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { forms, goals, trackedSites } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { loadChannels } from "@/lib/revenue/channels";
import { siteSignupWhere, websiteResultsIn, type WebsiteResults } from "@/lib/revenue/results";
import { periodRange, type Range } from "./period";
import { readCounts, visitWhere } from "./query";
import type { WebsiteQuestion } from "./website";
import { GOAL_REFUSE } from "./goal-words";

/**
 * With the estimate on, the conversion rate is converting visitors over visitors; on a views-only site each matching
 * action or view is one conversion, per 100 arrivals. Goal value is per currency, never added to Fennec's revenue.
 */

export const GOAL_LIMITS = { live: 50, name: 80, path: 300, value: 1_000_000_000 } as const;
export type GoalRow = typeof goals.$inferSelect;
export type GoalKind = "event" | "page" | "signup";

export interface GoalInput {
  name?: unknown;
  site_id?: unknown;
  kind?: unknown;
  event_name?: unknown;
  prop_key?: unknown;
  prop_value?: unknown;
  path?: unknown;
  form_id?: unknown;
  value_kind?: unknown;
  value?: unknown;
  currency?: unknown;
}

const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export async function readGoal(dbx: DbOrTx, input: GoalInput): Promise<Refused | Omit<typeof goals.$inferInsert, "id">> {
  const name = str(input.name).replace(/\s+/g, " ");
  if (!name || name.length > GOAL_LIMITS.name) return { error: GOAL_REFUSE.name };
  const kind = str(input.kind) as GoalKind;
  if (!["event", "page", "signup"].includes(kind)) return { error: GOAL_REFUSE.kind };
  let siteId: string | null = null;
  if (str(input.site_id)) {
    const [site] = await dbx.select({ id: trackedSites.id }).from(trackedSites).where(eq(trackedSites.id, str(input.site_id))).limit(1);
    if (!site) return { error: GOAL_REFUSE.site(str(input.site_id)) };
    siteId = site.id;
  }
  const out: Omit<typeof goals.$inferInsert, "id"> = { name, siteId, kind, eventName: null, propKey: null, propValue: null, pathPattern: null, formId: null, valueKind: "none", valueMinor: null, currency: null };
  if (kind === "event") {
    const ev = str(input.event_name).replace(/\s+/g, " ");
    if (!ev || ev.length > 60) return { error: GOAL_REFUSE.event };
    out.eventName = ev;
    const key = str(input.prop_key).toLowerCase();
    const val = str(input.prop_value);
    if (key || val) {
      if (!/^[a-z0-9_]{1,40}$/.test(key) || !val || val.length > 100) return { error: GOAL_REFUSE.prop };
      out.propKey = key;
      out.propValue = val;
    }
  } else if (kind === "page") {
    const path = str(input.path);
    if (!path.startsWith("/") || path.length > GOAL_LIMITS.path || path.replace(/\*+$/, "").includes("*")) return { error: GOAL_REFUSE.path };
    out.pathPattern = path;
  } else if (str(input.form_id)) {
    const [form] = await dbx.select({ id: forms.id }).from(forms).where(eq(forms.id, str(input.form_id))).limit(1);
    if (!form) return { error: GOAL_REFUSE.form(str(input.form_id)) };
    out.formId = form.id;
  }
  const valueKind = str(input.value_kind) || "none";
  if (valueKind === "fixed") {
    const amount = typeof input.value === "number" ? input.value : Number(str(input.value));
    const currency = str(input.currency).toUpperCase();
    if (!Number.isFinite(amount) || amount < 0 || amount > GOAL_LIMITS.value || !CURRENCIES.has(currency)) return { error: GOAL_REFUSE.value };
    Object.assign(out, { valueKind: "fixed", valueMinor: Math.round(amount * 100), currency });
  } else if (valueKind === "event") {
    if (kind !== "event") return { error: GOAL_REFUSE.eventValue };
    out.valueKind = "event";
  } else if (valueKind !== "none") return { error: GOAL_REFUSE.value };
  return out;
}

export async function listGoals(dbx: DbOrTx, opts: { archived?: boolean } = {}): Promise<GoalRow[]> {
  return dbx
    .select()
    .from(goals)
    .where(opts.archived ? undefined : isNull(goals.archivedAt))
    .orderBy(asc(goals.position), asc(goals.createdAt));
}

export async function addGoal(db: Db, by: User, input: GoalInput): Promise<Refused | GoalRow> {
  return db.transaction(async (tx) => {
    const read = await readGoal(tx, input);
    if ("error" in read) return read;
    const [{ n }] = (await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM goals WHERE archived_at IS NULL`)) as unknown as [{ n: number }];
    if (n >= GOAL_LIMITS.live) return { error: GOAL_REFUSE.tooMany };
    const [row] = await tx.insert(goals).values({ id: newId("gol"), ...read, position: n, createdBy: by.id }).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "goal.added", targetType: "goal", targetId: row!.id });
    return row!;
  });
}

export async function updateGoal(db: Db, by: User, id: string, input: GoalInput): Promise<Refused | GoalRow> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(goals).where(eq(goals.id, id)).for("update").limit(1);
    if (!row || row.archivedAt) return { error: GOAL_REFUSE.notFound(id) };
    const merged: GoalInput = {
      name: input.name ?? row.name,
      site_id: input.site_id !== undefined ? input.site_id : (row.siteId ?? ""),
      kind: input.kind ?? row.kind,
      event_name: input.event_name ?? row.eventName,
      prop_key: input.prop_key !== undefined ? input.prop_key : row.propKey,
      prop_value: input.prop_value !== undefined ? input.prop_value : row.propValue,
      path: input.path ?? row.pathPattern,
      form_id: input.form_id !== undefined ? input.form_id : row.formId,
      value_kind: input.value_kind ?? row.valueKind,
      value: input.value ?? (row.valueMinor === null ? undefined : row.valueMinor / 100),
      currency: input.currency ?? row.currency,
    };
    const read = await readGoal(tx, merged);
    if ("error" in read) return read;
    const [saved] = await tx.update(goals).set({ ...read, updatedAt: new Date() }).where(eq(goals.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "goal.changed", targetType: "goal", targetId: id });
    return saved!;
  });
}

export async function archiveGoal(db: Db, by: User, id: string): Promise<Refused | GoalRow> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(goals).where(eq(goals.id, id)).for("update").limit(1);
    if (!row || row.archivedAt) return { error: GOAL_REFUSE.notFound(id) };
    const [saved] = await tx.update(goals).set({ archivedAt: new Date(), updatedAt: new Date() }).where(eq(goals.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "goal.archived", targetType: "goal", targetId: id });
    return saved!;
  });
}

export function goalWhat(g: Pick<GoalRow, "kind" | "eventName" | "propKey" | "propValue" | "pathPattern" | "formId">, formName?: string | null): string {
  if (g.kind === "event") return `Action: ${g.eventName}${g.propKey ? `, with ${g.propKey} ${g.propValue}` : ""}`;
  if (g.kind === "page") return `Page: ${g.pathPattern}`;
  return g.formId ? `Sign-up on ${formName ?? "one form"}` : "Sign-up on any form";
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
/** `*` at the end matches anything after it. */
function pathCondition(pattern: string, col: SQL): SQL {
  const stem = pattern.replace(/\*+$/, "");
  return stem.length < pattern.length ? sql`${col} LIKE ${`${escapeLike(stem)}%`}` : sql`${col} = ${pattern}`;
}
export const pathMatches = (pattern: string, path: string): boolean => {
  const stem = pattern.replace(/\*+$/, "");
  return stem.length < pattern.length ? path.startsWith(stem) : path === pattern;
};

/** Null for a sign-up goal or a property: the rows hold neither. */
export function rowReached(g: GoalRow): SQL | null {
  if (g.kind === "event") return g.propKey ? null : sql`${g.eventName} = ANY(r.actions)`;
  if (g.kind === "page") return sql`EXISTS (SELECT 1 FROM unnest(r.paths) AS gp(p) WHERE ${pathCondition(g.pathPattern!, sql`gp.p`)})`;
  return null;
}

export interface GoalFigures {
  completions: number;
  /** Null on a views-only view or a sign-up goal. */
  converting: number | null;
  visitors: number | null;
  ratePercent: number | null;
  visits: number;
  per100Visits: number | null;
  /** In hundredths. */
  value: Array<{ currency: string; minor: number }>;
  /** Null where no site remembers. */
  remembered: { converted: number; visits: number; medianSeconds: number | null } | null;
}

const J = (v: unknown) => JSON.stringify(v);
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);

function goalSites(g: GoalRow, base: WebsiteResults): string[] {
  const scoped = base.scope.kind === "site" ? [base.scope.siteId] : base.scope.kind === "all" ? base.sites.map((s) => s.id) : [];
  return g.siteId ? scoped.filter((id) => id === g.siteId) : scoped;
}

export async function goalFigures(dbx: DbOrTx, g: GoalRow, q: WebsiteQuestion, now = new Date(), base?: WebsiteResults): Promise<GoalFigures> {
  const range = periodRange(q.period, now);
  const b = base ?? (await websiteResultsIn(dbx, q.scope, range, now));
  const ids = goalSites(g, b);
  const estimate = b.estimate === "all";
  const completions = await goalCompletions(dbx, g, ids, range, b.scope.kind === "all");
  const value = await goalValue(dbx, g, ids, range, completions);
  let converting: number | null = null;
  let visitors: number | null = null;
  let visits = b.band.visits;
  const reached = rowReached(g);
  if (estimate && ids.length) {
    const where = visitWhere(q.filters, await loadChannels(dbx));
    const [row] = await dbx.execute<{ visitors: number; visits: number; converting: number }>(sql`
      SELECT count(DISTINCT (r.site_id, r.day, r.day_number))::int AS visitors, count(*)::int AS visits,
             ${reached ? sql`count(DISTINCT (r.site_id, r.day, r.day_number)) FILTER (WHERE ${reached})::int` : sql`0`} AS converting
      FROM site_visit_rows r
      WHERE r.site_id IN (SELECT value FROM json_array_elements_text(${J(ids)}::json)) AND r.day BETWEEN ${range.from}::date AND ${range.to}::date AND ${where}`);
    visitors = row?.visitors ?? 0;
    visits = row?.visits ?? 0;
    converting = reached ? (row?.converting ?? 0) : null;
  }
  const remembering = b.sites.some((s) => ids.includes(s.id) && s.mode === "remember");
  return {
    completions,
    converting,
    visitors,
    ratePercent: converting !== null && visitors ? pct(converting, visitors) : null,
    visits,
    per100Visits: visits ? Math.round((completions / visits) * 1000) / 10 : null,
    value,
    remembered: remembering ? await rememberedReached(dbx, g, ids, range) : null,
  };
}

/**
 * By Website's own rule (`siteSignupWhere`), so the goal and the overview agree; `all` when the question is every
 * site.
 */
async function siteSignups(dbx: DbOrTx, ids: readonly string[], all: boolean): Promise<SQL> {
  if (!ids.length) return sql`false`;
  const hosts = (await dbx.select({ hosts: trackedSites.hosts }).from(trackedSites).where(inArray(trackedSites.id, [...ids]))).flatMap((s) => s.hosts);
  return siteSignupWhere({ all, hosts });
}

async function goalCompletions(dbx: DbOrTx, g: GoalRow, ids: readonly string[], range: Range, all = false): Promise<number> {
  if (g.kind === "signup") {
    const [row] = await dbx.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM form_signups s WHERE s.created_at >= ${utcStart(range.from)} AND s.created_at < ${utcStart(range.to, 1)}
        ${g.formId ? sql`AND s.form_id = ${g.formId}` : sql``} AND ${await siteSignups(dbx, ids, all)}`);
    return row?.n ?? 0;
  }
  if (!ids.length) return 0;
  if (g.kind === "event") {
    const [row] = g.propKey
      ? await readCounts<{ events: number }>(dbx, "prop", ids, range, [], ["events"], sql`name = ${g.eventName} AND key = ${g.propKey} AND value = ${g.propValue}`)
      : await readCounts<{ events: number }>(dbx, "event", ids, range, [], ["events"], sql`name = ${g.eventName}`);
    return row?.events ?? 0;
  }
  const [row] = await readCounts<{ views: number }>(dbx, "page", ids, range, [], ["views"], pathCondition(g.pathPattern!, sql`path`));
  return row?.views ?? 0;
}

async function goalValue(dbx: DbOrTx, g: GoalRow, ids: readonly string[], range: Range, completions: number): Promise<Array<{ currency: string; minor: number }>> {
  if (g.valueKind === "fixed") return completions ? [{ currency: g.currency!, minor: completions * Number(g.valueMinor) }] : [];
  if (g.valueKind !== "event" || !ids.length) return [];
  const rows = g.propKey
    ? await readCounts<{ currency: string; value_minor: number }>(dbx, "prop", ids, range, ["currency"], ["value_minor"], sql`name = ${g.eventName} AND key = ${g.propKey} AND value = ${g.propValue} AND currency <> ''`)
    : await readCounts<{ currency: string; value_minor: number }>(dbx, "event", ids, range, ["currency"], ["value_minor"], sql`name = ${g.eventName} AND currency <> ''`);
  return rows.filter((r) => r.value_minor > 0).map((r) => ({ currency: r.currency, minor: r.value_minor })).sort((a, b) => b.minor - a.minor);
}

async function rememberedReached(dbx: DbOrTx, g: GoalRow, ids: readonly string[], range: Range): Promise<{ converted: number; visits: number; medianSeconds: number | null }> {
  // The seconds into the visit it was first reached, or null when it was not.
  const firstAt =
    g.kind === "event"
      ? sql`(SELECT extract(epoch FROM min(te.at) - v.started_at) FROM tracked_events te WHERE te.visit_id = v.id AND te.name = ${g.eventName}${g.propKey ? sql` AND te.props->>${g.propKey} = ${g.propValue}` : sql``})`
      : g.kind === "page"
        ? sql`(SELECT min(v.path_secs[gp.i]) FROM unnest(v.paths) WITH ORDINALITY AS gp(p, i) WHERE ${pathCondition(g.pathPattern!, sql`gp.p`)})`
        : null;
  const reached = firstAt
    ? sql`${firstAt} IS NOT NULL`
    : sql`EXISTS (SELECT 1 FROM form_signups s WHERE s.contact_id = v.contact_id ${g.formId ? sql`AND s.form_id = ${g.formId}` : sql``} AND s.created_at BETWEEN v.started_at AND v.last_at + interval '30 minutes')`;
  const [row] = await dbx.execute<{ visits: number; converted: number; median: number | null }>(sql`
    SELECT count(*)::int AS visits, count(*) FILTER (WHERE ${reached})::int AS converted,
           ${firstAt ? sql`percentile_cont(0.5) WITHIN GROUP (ORDER BY greatest(0, ${firstAt}))` : sql`NULL`}::float AS median
    FROM site_visits v
    WHERE v.site_id IN (SELECT value FROM json_array_elements_text(${J(ids)}::json)) AND v.started_at >= ${utcStart(range.from)} AND v.started_at < ${utcStart(range.to, 1)}`);
  return { converted: row?.converted ?? 0, visits: row?.visits ?? 0, medianSeconds: row?.median === null || row?.median === undefined ? null : Math.round(Number(row.median)) };
}

export async function formNames(dbx: DbOrTx): Promise<Map<string, string>> {
  return new Map((await dbx.select({ id: forms.id, name: forms.name }).from(forms).where(and(isNull(forms.archivedAt)))).map((f) => [f.id, f.name]));
}
