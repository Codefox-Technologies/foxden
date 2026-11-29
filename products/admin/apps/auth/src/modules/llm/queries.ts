import { and, eq, gte, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { DbOrTx } from "@/db/client";
import { llmUsage, orgs } from "@/db/schema";
import { anyProviderForModel } from "./pricing";

/**
 * Read-only aggregate queries for the usage console (A9). Every query here is
 * window-bounded — a dashboard with no time bound is a query that gets slower
 * every day this table exists, on the one page an operator opens most.
 *
 * **`usageByOrg` is a `LEFT JOIN`, not an inner one.** An unattributed row
 * (`org_id IS NULL`, `attribution = 'unresolved'`) is real spend against a
 * real credential — dropping it from the breakdown would make the dashboard's
 * total not match the sum of its own rows, which is the specific way a
 * dashboard trains people to stop trusting it.
 */

const DEFAULT_WINDOW_DAYS = 30;

function windowStart(windowDays: number): Date {
  return new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
}

export interface UsageWindowOptions {
  /** How many days back to look, from now. Defaults to 30. */
  windowDays?: number;
  app?: AppId;
  /** One person's calls only (0049), for their own usage on /profile. */
  identityId?: string;
}

function windowConditions(options: UsageWindowOptions) {
  const conditions = [gte(llmUsage.startedAt, windowStart(options.windowDays ?? DEFAULT_WINDOW_DAYS))];
  if (options.app) conditions.push(eq(llmUsage.app, options.app));
  if (options.identityId) conditions.push(eq(llmUsage.identityId, options.identityId));
  return and(...conditions);
}

/** Postgres returns a `bigint` SUM as text (see `feed/service.ts`'s cursor
 *  cast) to avoid precision loss over the wire; safe to convert back to a
 *  JS number here since no real bill approaches Number.MAX_SAFE_INTEGER
 *  micro-USD. */
function toNumber(value: string | number | null | undefined): number {
  return Number(value ?? 0);
}

export interface UsageTotals {
  calls: number;
  succeededCalls: number;
  failedCalls: number;
  costMicroUsd: number;
  /** Calls whose org attribution never resolved — visible, never hidden. */
  unresolvedAttributionCalls: number;
  /** Succeeded calls whose model has no entry in `pricing.ts` — `null` cost,
   *  never silently `0`. */
  unpricedCalls: number;
}

/** The dashboard's headline Stat row. */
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

export interface UsageEnforcementSnapshot {
  /** Calls in the last rolling 24h — what `dailyCallLimit` is compared to. */
  dailyCalls: number;
  /** Spend in the last rolling 30 days — what `monthlySpendLimitMicroUsd` is
   *  compared to. Unpriced calls (`cost_micro_usd IS NULL`) contribute 0, so a
   *  model `pricing.ts` does not know about can never be *stopped* by a spend
   *  cap — the dashboard's "unpriced calls" stat is the thing that surfaces
   *  that gap, and the daily call ceiling is what bounds it. */
  monthlySpendMicroUsd: number;
}

/**
 * Both windows an app's ceilings are expressed in, in ONE round-trip.
 *
 * This runs on every gateway call, in front of the provider request — two
 * separate `usageTotals` calls would put two sequential queries on the hot path
 * of every product's AI feature to answer one question. `filter (where ...)`
 * over the wider window gives the narrow one for free.
 */
export async function usageEnforcementSnapshot(
  db: DbOrTx,
  app: AppId,
): Promise<UsageEnforcementSnapshot> {
  const dayStart = windowStart(1);

  const rows = await db
    .select({
      // `.toISOString()`, not the bare Date: interpolated into a raw `sql`
      // fragment, drizzle can't apply the column's timestamp mapper (it does for
      // the `gte(...)` in `.where` below, which binds an ISO string), so a bare
      // Date reaches postgres-js unmapped and its param serializer throws
      // ("Received an instance of Date") — 500ing every gateway call before it
      // ever routes. Bind the same ISO-string form the column comparison uses.
      dailyCalls: sql<number>`count(*) filter (where ${llmUsage.startedAt} >= ${dayStart.toISOString()})::int`,
      monthlySpendMicroUsd: sql<string>`coalesce(sum(${llmUsage.costMicroUsd}), 0)::text`,
    })
    .from(llmUsage)
    .where(and(eq(llmUsage.app, app), gte(llmUsage.startedAt, windowStart(DEFAULT_WINDOW_DAYS))));

  const row = rows[0];
  return {
    dailyCalls: row?.dailyCalls ?? 0,
    monthlySpendMicroUsd: toNumber(row?.monthlySpendMicroUsd),
  };
}

export interface UsageByOrgRow {
  /** `null` for the unattributed bucket — see the module doc above. */
  orgId: string | null;
  /** `null` alongside `orgId === null`, or when the org has since been deleted. */
  orgName: string | null;
  calls: number;
  costMicroUsd: number;
}

/** Spend and volume by org, unattributed volume included via `LEFT JOIN`. */
export async function usageByOrg(
  db: DbOrTx,
  options: UsageWindowOptions = {},
): Promise<UsageByOrgRow[]> {
  const rows = await db
    .select({
      orgId: llmUsage.orgId,
      orgName: orgs.name,
      calls: sql<number>`count(*)::int`,
      costMicroUsd: sql<string>`coalesce(sum(${llmUsage.costMicroUsd}), 0)::text`,
    })
    .from(llmUsage)
    .leftJoin(orgs, eq(llmUsage.orgId, orgs.id))
    .where(windowConditions(options))
    .groupBy(llmUsage.orgId, orgs.name)
    .orderBy(sql`coalesce(sum(${llmUsage.costMicroUsd}), 0) desc`);

  return rows.map((r) => ({
    orgId: r.orgId,
    orgName: r.orgName,
    calls: r.calls,
    costMicroUsd: toNumber(r.costMicroUsd),
  }));
}

export interface UsageByAppRow {
  app: AppId;
  calls: number;
  costMicroUsd: number;
}

/** Spend and volume by app. */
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

export interface UsageByModelRow {
  model: string;
  calls: number;
  costMicroUsd: number;
}

/** Spend and volume by model — the breakdown that shows a routing change's effect. */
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

export interface UsageByProviderRow {
  /** A `ProviderId`, or `"unknown"` for a model no longer in `pricing.ts`. */
  provider: string;
  calls: number;
  costMicroUsd: number;
  /** Succeeded calls this vendor served whose cost is null — see `usageTotals`. */
  unpricedCalls: number;
  models: string[];
}

/**
 * Spend and volume by model VENDOR.
 *
 * Folded in TypeScript from {@link usageByModel} rather than grouped in SQL,
 * because the vendor is not a column: `pricing.ts`'s model table is the one
 * mapping from a model to who serves it, and storing a second copy on every
 * usage row is a copy that can disagree with the model beside it. The fold is
 * over at most a few dozen model rows, so the cost of doing it here is nil and
 * the cost of the alternative is a migration plus a class of drift.
 *
 * A model whose entry was later removed from `pricing.ts` folds into
 * `"unknown"` rather than being dropped — its spend was real, and a vendor
 * split that silently omits it does not add up to the headline total.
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

/**
 * The fold itself, pure and exported so it can be tested without a database —
 * the two properties that matter (the split adds up to the headline total, and
 * a retired model keeps its spend under `unknown`) are properties of this
 * arithmetic, not of the two queries feeding it.
 */
export function foldByProvider(
  byModel: UsageByModelRow[],
  unpriced: Map<string, number>,
): UsageByProviderRow[] {
  const buckets = new Map<string, UsageByProviderRow>();
  for (const row of byModel) {
    // Audio models included: a transcription or speech row lands under its vendor, not `unknown`.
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

/**
 * Succeeded-but-unpriced call counts per model.
 *
 * Split out so the vendor fold can say WHICH vendor a null-cost call came
 * from. The headline "unpriced calls" stat answers "is there a gap"; this
 * answers "whose", which is the question that leads to the fix.
 */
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
  /** `YYYY-MM-DD`, UTC — a stable, sortable string rather than a Date the
   *  console would have to re-format identically everywhere it is shown. */
  day: string;
  calls: number;
  costMicroUsd: number;
}

/** Spend and volume by day, oldest first — the shape a sparkline or a trend line reads. */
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
 * {@link usageByDay} with the quiet days put back, oldest first.
 *
 * `GROUP BY` only returns days that have rows, so a 30-day window with three
 * busy days comes back as three rows — and a chart drawn straight from that
 * puts them side by side, which reads as three consecutive days of traffic
 * rather than three spikes a fortnight apart. The gaps are the information.
 *
 * Pure and exported for the same reason as {@link foldByProvider}: what has to
 * stay true here (every row lands in a bucket, so the chart sums to the same
 * total the headline stat shows) is a property of this arithmetic and not of
 * the query feeding it.
 *
 * Spans `windowDays + 1` calendar days, because the window is a rolling
 * `now - windowDays` *timestamp*, not a date boundary: the oldest day it can
 * return is a partial one, and a series that stopped at `windowDays` buckets
 * would have nowhere to put it.
 */
export function fillDailySeries(
  rows: UsageByDayRow[],
  windowDays: number,
  now: Date = new Date(),
): UsageByDayRow[] {
  const byDay = new Map(rows.map((row) => [row.day, row]));
  const series: UsageByDayRow[] = [];

  for (let back = windowDays; back >= 0; back--) {
    // `Date.UTC` normalizes an out-of-range day-of-month itself, so this walks
    // back across month and year boundaries without any calendar arithmetic
    // here. UTC throughout, to match `to_char(... at time zone 'utc')` above.
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - back));
    const day = date.toISOString().slice(0, 10);
    const row = byDay.get(day);
    series.push({ day, calls: row?.calls ?? 0, costMicroUsd: row?.costMicroUsd ?? 0 });
  }

  return series;
}
