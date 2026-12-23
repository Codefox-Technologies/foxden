import { and, eq, gte, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { DbOrTx } from "@/db/client";
import { appIdentities, llmUsage } from "@/db/schema";
import { anyProviderForModel } from "./pricing";

/** Every query here is bounded by a window, or it gets slower every day. */

const DEFAULT_WINDOW_DAYS = 30;

function windowStart(windowDays: number): Date {
  return new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
}

interface UsageWindowOptions {
  windowDays?: number;
  app?: AppId;
  identityId?: string;
}

function windowConditions(options: UsageWindowOptions) {
  const conditions = [gte(llmUsage.startedAt, windowStart(options.windowDays ?? DEFAULT_WINDOW_DAYS))];
  if (options.app) conditions.push(eq(llmUsage.app, options.app));
  if (options.identityId) conditions.push(eq(llmUsage.identityId, options.identityId));
  return and(...conditions);
}

/**
 * Postgres returns a `bigint` SUM as text. Safe as a JS number: no real bill nears Number.MAX_SAFE_INTEGER
 * micro-USD.
 */
function toNumber(value: string | number | null | undefined): number {
  return Number(value ?? 0);
}

interface UsageTotals {
  calls: number;
  succeededCalls: number;
  failedCalls: number;
  costMicroUsd: number;
  unresolvedAttributionCalls: number;
  /** Their cost is `null`, never silently `0`. */
  unpricedCalls: number;
}

export async function usageTotals(db: DbOrTx, options: UsageWindowOptions = {}): Promise<UsageTotals> {
  const rows = await db
    .select({
      calls: sql<number>`count(*)::int`,
      succeededCalls: sql<number>`count(*) filter (where ${llmUsage.status} = 'succeeded')::int`,
      failedCalls: sql<number>`count(*) filter (where ${llmUsage.status} = 'failed')::int`,
      costMicroUsd: sql<string>`coalesce(sum(${llmUsage.costMicroUsd}), 0)::text`,
      unresolvedAttributionCalls: sql<number>`count(*) filter (where ${llmUsage.attribution} = 'unresolved')::int`,
      unpricedCalls: sql<number>`count(*) filter (where ${llmUsage.status} = 'succeeded' and ${llmUsage.costMicroUsd} is null)::int`,
    })
    .from(llmUsage)
    .where(windowConditions(options));

  const row = rows[0];
  return {
    calls: row?.calls ?? 0,
    succeededCalls: row?.succeededCalls ?? 0,
    failedCalls: row?.failedCalls ?? 0,
    costMicroUsd: toNumber(row?.costMicroUsd),
    unresolvedAttributionCalls: row?.unresolvedAttributionCalls ?? 0,
    unpricedCalls: row?.unpricedCalls ?? 0,
  };
}

interface UsageEnforcementSnapshot {
  dailyCalls: number;
  /**
   * The last rolling 30 days. Unpriced calls contribute 0, so only the daily call ceiling bounds a model
   * `pricing.ts` does not know.
   */
  monthlySpendMicroUsd: number;
  /** The last rolling 30 days, what the deployment's total cap is compared to. */
  totalMonthlySpendMicroUsd: number;
  /** Across every app; null when the call names nobody this service knows. */
  person: { dailyCalls: number; monthlySpendMicroUsd: number } | null;
}

/**
 * ONE round trip, because it runs in front of every gateway call. `filter (where ...)` over the wider window
 * gives the narrow one.
 */
export async function usageEnforcementSnapshot(
  db: DbOrTx,
  app: AppId,
  /**
   * For `management` an identity id, for any other app resolved through `app_identities`. Null, or naming
   * nobody: no person.
   */
  externalUserId: string | null = null,
): Promise<UsageEnforcementSnapshot> {
  const dayStart = windowStart(1).toISOString();
  // `.toISOString()`: in a raw `sql` fragment drizzle applies no timestamp mapper, and postgres-js throws on a
  // bare Date.
  const person =
    externalUserId === null
      ? sql`null::text`
      : app === "management"
        ? sql`${externalUserId}::text`
        : sql`(select ${appIdentities.identityId} from ${appIdentities} where ${appIdentities.app} = ${app} and ${appIdentities.externalUserId} = ${externalUserId} limit 1)`;

  // Every app's rows, because the total and the person's numbers span apps. Index-only on llm_usage_started_idx;
  // a rolling counter if volume ever makes this measurable.
  const rows = await db
    .select({
      dailyCalls: sql<number>`count(*) filter (where ${llmUsage.app} = ${app} and ${llmUsage.startedAt} >= ${dayStart})::int`,
      monthlySpendMicroUsd: sql<string>`coalesce(sum(${llmUsage.costMicroUsd}) filter (where ${llmUsage.app} = ${app}), 0)::text`,
      totalMonthlySpendMicroUsd: sql<string>`coalesce(sum(${llmUsage.costMicroUsd}), 0)::text`,
      personId: sql<string | null>`${person}`,
      personDailyCalls: sql<number>`count(*) filter (where ${llmUsage.identityId} = ${person} and ${llmUsage.startedAt} >= ${dayStart})::int`,
      personMonthlySpendMicroUsd: sql<string>`coalesce(sum(${llmUsage.costMicroUsd}) filter (where ${llmUsage.identityId} = ${person}), 0)::text`,
    })
    .from(llmUsage)
    .where(gte(llmUsage.startedAt, windowStart(DEFAULT_WINDOW_DAYS)));

  const row = rows[0];
  return {
    dailyCalls: row?.dailyCalls ?? 0,
    monthlySpendMicroUsd: toNumber(row?.monthlySpendMicroUsd),
    totalMonthlySpendMicroUsd: toNumber(row?.totalMonthlySpendMicroUsd),
    person: row?.personId
      ? { dailyCalls: row.personDailyCalls ?? 0, monthlySpendMicroUsd: toNumber(row.personMonthlySpendMicroUsd) }
      : null,
  };
}

interface UsageByAppRow {
  app: AppId;
  calls: number;
  costMicroUsd: number;
}

export async function usageByApp(
  db: DbOrTx,
  options: UsageWindowOptions = {},
): Promise<UsageByAppRow[]> {
  const rows = await db
    .select({
      app: llmUsage.app,
      calls: sql<number>`count(*)::int`,
      costMicroUsd: sql<string>`coalesce(sum(${llmUsage.costMicroUsd}), 0)::text`,
    })
    .from(llmUsage)
    .where(windowConditions(options))
    .groupBy(llmUsage.app)
    .orderBy(sql`coalesce(sum(${llmUsage.costMicroUsd}), 0) desc`);

  return rows.map((r) => ({ app: r.app, calls: r.calls, costMicroUsd: toNumber(r.costMicroUsd) }));
}

interface UsageByModelRow {
  model: string;
  calls: number;
  costMicroUsd: number;
}

export async function usageByModel(
  db: DbOrTx,
  options: UsageWindowOptions = {},
): Promise<UsageByModelRow[]> {
  const rows = await db
    .select({
      model: llmUsage.model,
      calls: sql<number>`count(*)::int`,
      costMicroUsd: sql<string>`coalesce(sum(${llmUsage.costMicroUsd}), 0)::text`,
    })
    .from(llmUsage)
    .where(windowConditions(options))
    .groupBy(llmUsage.model)
    .orderBy(sql`coalesce(sum(${llmUsage.costMicroUsd}), 0) desc`);

  return rows.map((r) => ({ model: r.model, calls: r.calls, costMicroUsd: toNumber(r.costMicroUsd) }));
}

interface UsageByProviderRow {
  /** `"unknown"` for a model no longer in `pricing.ts`. */
  provider: string;
  calls: number;
  costMicroUsd: number;
  unpricedCalls: number;
  models: string[];
}

/**
 * Folded from {@link usageByModel}, not grouped in SQL: the vendor is not a column, because a stored copy
 * could disagree with the model. A model removed from `pricing.ts` folds into `"unknown"`, so the split still
 * adds up to the total.
 */
export async function usageByProvider(
  db: DbOrTx,
  options: UsageWindowOptions = {},
): Promise<UsageByProviderRow[]> {
  const [byModel, unpriced] = await Promise.all([
    usageByModel(db, options),
    unpricedCallsByModel(db, options),
  ]);
  return foldByProvider(byModel, unpriced);
}

/** Pure and exported so it is tested without a database. */
function foldByProvider(
  byModel: UsageByModelRow[],
  unpriced: Map<string, number>,
): UsageByProviderRow[] {
  const buckets = new Map<string, UsageByProviderRow>();
  for (const row of byModel) {
    const provider = anyProviderForModel(row.model) ?? "unknown";
    const bucket = buckets.get(provider) ?? {
      provider,
      calls: 0,
      costMicroUsd: 0,
      unpricedCalls: 0,
      models: [],
    };
    bucket.calls += row.calls;
    bucket.costMicroUsd += row.costMicroUsd;
    bucket.unpricedCalls += unpriced.get(row.model) ?? 0;
    bucket.models.push(row.model);
    buckets.set(provider, bucket);
  }

  return [...buckets.values()].sort((a, b) => b.costMicroUsd - a.costMicroUsd);
}

/** Says WHOSE calls have no price. */
async function unpricedCallsByModel(
  db: DbOrTx,
  options: UsageWindowOptions = {},
): Promise<Map<string, number>> {
  const rows = await db
    .select({
      model: llmUsage.model,
      unpriced: sql<number>`count(*) filter (where ${llmUsage.status} = 'succeeded' and ${llmUsage.costMicroUsd} is null)::int`,
    })
    .from(llmUsage)
    .where(windowConditions(options))
    .groupBy(llmUsage.model);

  return new Map(rows.map((r) => [r.model, r.unpriced]));
}

export interface UsageByDayRow {
  /** `YYYY-MM-DD`, UTC. */
  day: string;
  calls: number;
  costMicroUsd: number;
}

export async function usageByDay(
  db: DbOrTx,
  options: UsageWindowOptions = {},
): Promise<UsageByDayRow[]> {
  const rows = await db
    .select({
      day: sql<string>`to_char(${llmUsage.startedAt} at time zone 'utc', 'YYYY-MM-DD')`,
      calls: sql<number>`count(*)::int`,
      costMicroUsd: sql<string>`coalesce(sum(${llmUsage.costMicroUsd}), 0)::text`,
    })
    .from(llmUsage)
    .where(windowConditions(options))
    .groupBy(sql`1`)
    .orderBy(sql`1`);

  return rows.map((r) => ({ day: r.day, calls: r.calls, costMicroUsd: toNumber(r.costMicroUsd) }));
}

/**
 * `GROUP BY` returns only days with rows, so a chart would put distant days side by side. Spans `windowDays +
 * 1` calendar days: the window is a rolling timestamp, so its oldest day is a partial one.
 */
export function fillDailySeries(
  rows: UsageByDayRow[],
  windowDays: number,
  now: Date = new Date(),
): UsageByDayRow[] {
  const byDay = new Map(rows.map((row) => [row.day, row]));
  const series: UsageByDayRow[] = [];

  for (let back = windowDays; back >= 0; back--) {
    // `Date.UTC` normalizes an out-of-range day itself. UTC throughout, to match `to_char(... at time zone 'utc')`
    // above.
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - back));
    const day = date.toISOString().slice(0, 10);
    const row = byDay.get(day);
    series.push({ day, calls: row?.calls ?? 0, costMicroUsd: row?.costMicroUsd ?? 0 });
  }

  return series;
}
