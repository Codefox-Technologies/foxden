import { randomBytes } from "node:crypto";
import { and, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { marketingCosts } from "@/lib/db/schema";
import { isDay } from "@/lib/time/zones";
import { loadChannels } from "./channels";
import { cleanTag } from "./collect";
import { objectNameSql } from "./people";
import type { Span } from "./revenue";
import { COSTS_COPY, COSTS_REFUSE } from "./words";

/**
 * A row from the paid area (`paid`) is read only here. A period's cost is pro-rated by days, in its own currency;
 * nothing is converted.
 */

export type CostRow = typeof marketingCosts.$inferSelect;
export const OBJECT_KINDS = ["campaign", "journey", "page", "form", "post", "short_link", "blog_post"] as const;

export interface CostInput {
  from_day?: unknown;
  to_day?: unknown;
  amount_minor?: unknown;
  currency?: unknown;
  channel_id?: unknown;
  campaign?: unknown;
  object_kind?: unknown;
  object_id?: unknown;
  note?: unknown;
  /** Count it as well as ad spend read on its channel and days (`countedDay`): a different spend, not the same twice. */
  count_with_ads?: unknown;
}

async function readCost(dbx: DbOrTx, input: CostInput, was: CostRow | null): Promise<Refused | Partial<typeof marketingCosts.$inferInsert>> {
  const out: Partial<typeof marketingCosts.$inferInsert> = {};
  const has = (k: keyof CostInput) => input[k] !== undefined;
  if (has("from_day") || !was) {
    if (!isDay(input.from_day)) return { error: COSTS_REFUSE.day };
    out.fromDay = input.from_day;
  }
  if (has("to_day") || !was) {
    if (!isDay(input.to_day)) return { error: COSTS_REFUSE.day };
    out.toDay = input.to_day;
  }
  const from = out.fromDay ?? was!.fromDay;
  const to = out.toDay ?? was!.toDay;
  if (to < from || (Date.parse(to) - Date.parse(from)) / 86_400_000 > 366) return { error: COSTS_REFUSE.span };
  if (has("amount_minor") || !was) {
    if (typeof input.amount_minor !== "number" || !Number.isSafeInteger(input.amount_minor) || input.amount_minor <= 0) return { error: COSTS_REFUSE.amount };
    out.amountMinor = input.amount_minor;
  }
  if (has("currency") || !was) {
    if (typeof input.currency !== "string" || !/^[A-Z]{3}$/.test(input.currency.trim().toUpperCase())) return { error: COSTS_REFUSE.currency };
    out.currency = input.currency.trim().toUpperCase();
  }
  if (has("channel_id") || !was) {
    const id = typeof input.channel_id === "string" ? input.channel_id : "";
    const ch = (await loadChannels(dbx)).channels.find((c) => c.id === id);
    if (!ch) return { error: COSTS_REFUSE.channel };
    out.channelId = ch.id;
  }
  if (has("campaign")) {
    // Cleaned as a link's utm_campaign is when a visit is counted, so the cost meets the touches it paid for.
    const raw = typeof input.campaign === "string" ? input.campaign : "";
    if (raw.length > 100) return { error: COSTS_REFUSE.campaign };
    out.campaignSlug = cleanTag(raw) || null;
  }
  if (has("object_kind") || has("object_id")) {
    const kind = input.object_kind === null || input.object_kind === "" ? null : input.object_kind;
    const id = input.object_id === null || input.object_id === "" ? null : input.object_id;
    if ((kind === null) !== (id === null) || (kind !== null && (!OBJECT_KINDS.includes(kind as never) || typeof id !== "string" || id.length > 120))) return { error: COSTS_REFUSE.thing };
    out.objectKind = kind as string | null;
    out.objectId = id as string | null;
  }
  if (has("note")) {
    const note = typeof input.note === "string" ? input.note.trim() : "";
    if (note.length > 300) return { error: COSTS_REFUSE.note };
    out.note = note || null;
  }
  if (has("count_with_ads")) {
    if (typeof input.count_with_ads !== "boolean") return { error: COSTS_REFUSE.countWithAds };
    out.countWithAds = input.count_with_ads;
  }
  return out;
}

export async function listCosts(dbx: DbOrTx, opts: { year?: number | null; source?: "manual" | "paid" | null } = {}): Promise<CostRow[]> {
  const year = opts.year ?? null;
  return dbx
    .select()
    .from(marketingCosts)
    .where(and(isNull(marketingCosts.removedAt), opts.source ? eq(marketingCosts.source, opts.source) : undefined, year ? sql`${marketingCosts.fromDay} <= ${`${year}-12-31`}::date AND ${marketingCosts.toDay} >= ${`${year}-01-01`}::date` : undefined))
    .orderBy(desc(marketingCosts.fromDay), desc(marketingCosts.createdAt))
    .limit(2000);
}

export async function thingNames(dbx: DbOrTx, things: Array<{ kind: string; id: string }>): Promise<Map<string, string>> {
  const keys = [...new Set(things.map((t) => `${t.kind}:${t.id}`))];
  if (!keys.length) return new Map();
  const rows = await dbx.execute<{ key: string; name: string | null }>(sql`
    SELECT k AS key, ${objectNameSql(sql`split_part(k, ':', 1)`, sql`substr(k, strpos(k, ':') + 1)`)} AS name
    FROM unnest(ARRAY[${sql.join(keys.map((k) => sql`${k}`), sql`, `)}]::text[]) AS k`);
  return new Map(rows.filter((r) => r.name).map((r) => [r.key, r.name!]));
}

export async function addCost(db: Db, by: User, input: CostInput): Promise<Refused | CostRow> {
  if (!canManage(by)) return { error: COSTS_REFUSE.manage };
  const fields = await readCost(db, input, null);
  if ("error" in fields) return fields as Refused;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(marketingCosts)
      .values({ ...(fields as typeof marketingCosts.$inferInsert), id: `cst_${randomBytes(8).toString("hex")}`, source: "manual", createdBy: by.id })
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "cost.added", targetType: "marketing_cost", targetId: row!.id });
    return row!;
  });
}

async function editable(dbx: DbOrTx, by: User, id: string): Promise<Refused | CostRow> {
  if (!canManage(by)) return { error: COSTS_REFUSE.manage };
  const [row] = await dbx.select().from(marketingCosts).where(and(eq(marketingCosts.id, id), isNull(marketingCosts.removedAt))).for("update").limit(1);
  if (!row) return { error: COSTS_REFUSE.notFound(id) };
  if (row.source === "paid") return { error: COSTS_REFUSE.fromAds };
  return row;
}

export async function updateCost(db: Db, by: User, id: string, input: CostInput): Promise<Refused | CostRow> {
  return db.transaction(async (tx) => {
    const was = await editable(tx, by, id);
    if ("error" in was) return was;
    const fields = await readCost(tx, input, was);
    if ("error" in fields) return fields as Refused;
    const [row] = await tx.update(marketingCosts).set({ ...fields, updatedAt: new Date() }).where(eq(marketingCosts.id, id)).returning();
    const switched = fields.countWithAds !== undefined && fields.countWithAds !== was.countWithAds;
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "cost.changed", targetType: "marketing_cost", targetId: id, meta: switched ? { count_with_ads: fields.countWithAds! } : undefined });
    return row!;
  });
}

export async function removeCost(db: Db, by: User, id: string): Promise<Refused | { removed: true }> {
  return db.transaction(async (tx) => {
    const was = await editable(tx, by, id);
    if ("error" in was) return was;
    await tx.update(marketingCosts).set({ removedAt: new Date(), updatedAt: new Date() }).where(eq(marketingCosts.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "cost.removed", targetType: "marketing_cost", targetId: id });
    return { removed: true as const };
  });
}

/** The one lock a writer of ads' costs holds to the end of its transaction (`costsFromSpend`, `recordAdCosts`). */
export async function adCostsLock(tx: DbOrTx): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('growth.ad_costs'))`);
}

/**
 * `want` is a query answering the rows ads should have now, one a day per ad account, channel, Growth campaign and
 * currency, each written by its key, so a restated day changes the same row. A row under `scope` that `want` no
 * longer answers, or whose account is not one of `live`, stops counting (`removed_at`). No read deletes a day, so a
 * day the platform stops listing keeps counting. Never a manual row.
 */
export async function recordAdCosts(dbx: DbOrTx, want: SQL, scope: { prefix: string; live: readonly string[] }): Promise<{ written: number; retired: number }> {
  await loadChannels(dbx);
  const live = sql`ARRAY[${sql.join([...scope.live, ""].map((p) => sql`${p}`), sql`, `)}]::text[]`;
  return dbx.transaction(async (tx) => {
    // `want` is read only once the lock is held, so no writer writes over what another committed after it read: that is
    // the whole of the order between two writers. No row carries a time to compare: a cost is several campaigns' figures
    // added, read at different moments. Rows are taken in key order in both statements.
    await adCostsLock(tx);
    const [r] = await tx.execute<{ written: number; retired: number }>(sql`
      WITH want AS MATERIALIZED (${want}),
      up AS (
        INSERT INTO marketing_costs (id, from_day, to_day, amount_minor, currency, channel_id, campaign_slug, source, external_ref)
        SELECT 'cst_' || substr(md5(w.external_ref || clock_timestamp()::text || random()::text), 1, 16), w.day, w.day, w.amount_minor, w.currency, w.channel_id, w.campaign_slug, 'paid', w.external_ref
        FROM want w ORDER BY w.external_ref
        ON CONFLICT (external_ref) WHERE external_ref IS NOT NULL DO UPDATE
          SET from_day = excluded.from_day, to_day = excluded.to_day, amount_minor = excluded.amount_minor, currency = excluded.currency, channel_id = excluded.channel_id,
              campaign_slug = excluded.campaign_slug, updated_at = now(), removed_at = NULL
          WHERE marketing_costs.removed_at IS NOT NULL OR (marketing_costs.from_day, marketing_costs.amount_minor, marketing_costs.currency, marketing_costs.channel_id, marketing_costs.campaign_slug)
              IS DISTINCT FROM (excluded.from_day, excluded.amount_minor, excluded.currency, excluded.channel_id, excluded.campaign_slug)
        RETURNING 1
      ),
      gone AS (
        UPDATE marketing_costs m SET removed_at = now(), updated_at = now()
        WHERE m.id IN (
          SELECT x.id FROM marketing_costs x
          WHERE x.source = 'paid' AND x.removed_at IS NULL
            AND ((starts_with(x.external_ref, ${scope.prefix}) AND NOT EXISTS (SELECT 1 FROM want w WHERE w.external_ref = x.external_ref))
              OR NOT EXISTS (SELECT 1 FROM unnest(${live}) AS l(prefix) WHERE l.prefix <> '' AND starts_with(x.external_ref, l.prefix)))
          ORDER BY x.external_ref FOR UPDATE)
        RETURNING 1
      )
      SELECT (SELECT count(*) FROM up)::int AS written, (SELECT count(*) FROM gone)::int AS retired`);
    return { written: r?.written ?? 0, retired: r?.retired ?? 0 };
  });
}

/**
 * The one place that says what synced spend covers. A row from ads is one day (`from_day` is its `to_day`), so the
 * lookup is a range of the index by channel and day.
 */
function adsDays(cost: string, lo: SQL, hi: SQL): SQL {
  const c = sql.raw(cost);
  return sql`SELECT DISTINCT ads.from_day FROM marketing_costs ads WHERE ads.source = 'paid' AND ads.removed_at IS NULL AND ads.channel_id = ${c}.channel_id AND ads.from_day BETWEEN ${lo} AND ${hi}`;
}

/**
 * Synced spend wins over recorded, for the same platform and days: a cost a person recorded does not count on a day
 * when synced spend is counted on its channel, in any currency, unless a manager counts it as well (`count_with_ads`:
 * a different spend, such as an agency's fee). Every sum of costs and every screen that says what is not counted
 * reads this one rule.
 */
export function countedDay(cost: string, day: SQL): SQL {
  const c = sql.raw(cost);
  return sql`(${c}.source = 'paid' OR ${c}.count_with_ads OR NOT EXISTS (${adsDays(cost, day, day)}))`;
}

function countedDays(cost: string, lo: SQL, hi: SQL): SQL {
  const c = sql.raw(cost);
  return sql`(CASE WHEN ${c}.source = 'paid' OR ${c}.count_with_ads THEN ${hi} - ${lo} + 1 ELSE ${hi} - ${lo} + 1 - (SELECT count(*) FROM (${adsDays(cost, lo, hi)}) AS covered)::int END)`;
}

export interface SpentRow {
  key: string;
  currency: string;
  minor: number;
  /** Of `minor`, what was read from ad platforms. */
  ads: number;
}

/**
 * In Fennec's time zone: a cost counts for the share of its days inside the period that it counts on (`countedDay`).
 * Per currency.
 */
export async function spentIn(dbx: DbOrTx, span: Span, by: "all" | "channel" | "campaign" | "content"): Promise<SpentRow[]> {
  const from = sql`(${span.from.toISOString()}::timestamptz AT TIME ZONE ${span.timeZone})::date`;
  const toExcl = sql`(${span.to.toISOString()}::timestamptz AT TIME ZONE ${span.timeZone})::date`;
  const key = by === "channel" ? sql`mc.channel_id` : by === "campaign" ? sql`coalesce(mc.campaign_slug, '')` : by === "content" ? sql`coalesce(mc.object_kind || ':' || mc.object_id, '')` : sql`''`;
  const rows = await dbx.execute<{ key: string; currency: string; minor: string; ads: string }>(sql`
    SELECT key, currency, sum(amount_minor * counted::numeric / days)::text AS minor,
           coalesce(sum(amount_minor * counted::numeric / days) FILTER (WHERE source = 'paid'), 0)::text AS ads
    FROM (
      SELECT ${key} AS key, mc.currency, mc.amount_minor, mc.source, mc.to_day - mc.from_day + 1 AS days,
             ${countedDays("mc", sql`greatest(mc.from_day, ${from})`, sql`least(mc.to_day, ${toExcl} - 1)`)} AS counted
      FROM marketing_costs mc
      WHERE mc.removed_at IS NULL AND mc.from_day < ${toExcl} AND mc.to_day >= ${from}
    ) c
    WHERE counted > 0
    GROUP BY 1, 2`);
  return rows.map((r) => ({ key: r.key, currency: r.currency, minor: Math.round(Number(r.minor)), ads: Math.round(Number(r.ads)) }));
}

export interface CostDays {
  covered: Array<{ from: string; to: string }>;
  notCounted: Array<{ from: string; to: string }>;
}

/**
 * For each cost a person recorded, the days synced ad spend covers on its channel, and the ones it is not counted on:
 * all of them, or none once a person counts it as well.
 */
export async function costDays(dbx: DbOrTx, costs: readonly CostRow[]): Promise<Map<string, CostDays>> {
  const ids = costs.filter((c) => c.source === "manual").map((c) => c.id);
  const out = new Map<string, CostDays>(ids.map((id) => [id, { covered: [], notCounted: [] }]));
  if (!ids.length) return out;
  const rows = await dbx.execute<{ id: string; day: string; counted: boolean }>(sql`
    SELECT mc.id, d.from_day::text AS day, ${countedDay("mc", sql`d.from_day`)} AS counted
    FROM marketing_costs mc CROSS JOIN LATERAL (${adsDays("mc", sql`mc.from_day`, sql`mc.to_day`)}) AS d
    WHERE mc.id IN (SELECT unnest(ARRAY[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::text[]))
    ORDER BY 1, 2`);
  const next = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const add = (runs: Array<{ from: string; to: string }>, day: string) => {
    const last = runs[runs.length - 1];
    if (last && next(last.to) === day) last.to = day;
    else runs.push({ from: day, to: day });
  };
  for (const r of rows) {
    const days = out.get(r.id)!;
    add(days.covered, r.day);
    if (!r.counted) add(days.notCounted, r.day);
  }
  return out;
}

export interface AdCostMonth {
  month: string;
  channelId: string;
  currency: string;
  minor: number;
  days: number;
}

export async function adCostsByMonth(dbx: DbOrTx, opts: { year?: number | null } = {}): Promise<AdCostMonth[]> {
  const year = opts.year ?? null;
  const rows = await dbx.execute<{ month: string; channel_id: string; currency: string; minor: string; days: number }>(sql`
    SELECT to_char(from_day, 'YYYY-MM') AS month, channel_id, currency, sum(amount_minor)::text AS minor, count(DISTINCT from_day)::int AS days
    FROM marketing_costs
    WHERE source = 'paid' AND removed_at IS NULL ${year ? sql`AND from_day BETWEEN ${`${year}-01-01`}::date AND ${`${year}-12-31`}::date` : sql``}
    GROUP BY 1, 2, 3 ORDER BY 1 DESC, 2, 3`);
  return rows.map((r) => ({ month: r.month, channelId: r.channel_id, currency: r.currency, minor: Number(r.minor), days: r.days }));
}

export function costDaysWhy(cost: Pick<CostRow, "countWithAds">, days: CostDays | undefined): string | null {
  if (!days?.covered.length) return null;
  return cost.countWithAds ? COSTS_COPY.countedAsWell(days.covered) : COSTS_COPY.notCounted(days.notCounted);
}
