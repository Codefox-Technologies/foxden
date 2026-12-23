import { sql } from "drizzle-orm";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";

/**
 * A fold deletes the month and writes it again, so it can run any number of times. A reader takes a month from its
 * twin only once `analytics_month_folds` names it.
 */

export const MONTH_ROWS = 5_000;

interface Twin {
  day: string;
  month: string;
  keys: readonly string[];
  attrs?: readonly string[];
  counts: ReadonlyArray<readonly [string, string]>;
  other: Readonly<Record<string, string>>;
}

export const TWINS: readonly Twin[] = [
  {
    day: "site_page_days",
    month: "site_page_months",
    keys: ["host", "path"],
    counts: [["views", "int"], ["arrivals", "int"], ["visitors", "int"], ["entries", "int"], ["entry_bounces", "int"], ["entry_seconds", "bigint"], ["exits", "int"]],
    other: { host: "", path: "other" },
  },
  {
    day: "site_source_days",
    month: "site_source_months",
    keys: ["source", "medium", "campaign", "content", "term", "referrer_host", "click_kind"],
    counts: [["arrivals", "int"], ["views", "int"], ["visitors", "int"], ["visits", "int"], ["bounces", "int"], ["visit_seconds", "bigint"]],
    other: { source: "other", medium: "", campaign: "", content: "", term: "", referrer_host: "", click_kind: "" },
  },
  {
    day: "site_landing_days",
    month: "site_landing_months",
    keys: ["path", "source", "medium", "campaign", "referrer_host"],
    counts: [["arrivals", "int"]],
    other: { path: "other", source: "", medium: "", campaign: "", referrer_host: "" },
  },
  { day: "site_device_days", month: "site_device_months", keys: ["device", "browser", "os"], counts: [["views", "int"], ["arrivals", "int"]], other: {} },
  {
    day: "site_event_days",
    month: "site_event_months",
    keys: ["name", "currency"],
    attrs: ["kind"],
    counts: [["events", "int"], ["value_minor", "bigint"]],
    other: { name: "other", kind: "custom" },
  },
  { day: "site_event_page_days", month: "site_event_page_months", keys: ["name", "path"], counts: [["events", "int"]], other: { path: "other" } },
  {
    day: "site_event_source_days",
    month: "site_event_source_months",
    keys: ["name", "source", "medium", "campaign", "referrer_host"],
    counts: [["events", "int"]],
    other: { source: "other", medium: "", campaign: "", referrer_host: "" },
  },
  {
    day: "site_event_prop_days",
    month: "site_event_prop_months",
    keys: ["name", "key", "value", "currency"],
    counts: [["events", "int"], ["value_minor", "bigint"]],
    other: { key: "other", value: "other" },
  },
  {
    day: "site_engagement_days",
    month: "site_engagement_months",
    keys: ["path"],
    counts: [["reports", "int"], ["engaged_ms", "bigint"], ["scroll_25", "int"], ["scroll_50", "int"], ["scroll_75", "int"], ["scroll_100", "int"]],
    other: { path: "other" },
  },
  { day: "site_flow_days", month: "site_flow_months", keys: ["from_path", "to_path"], counts: [["n", "int"]], other: { from_path: "other", to_path: "other" } },
];

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

export const monthOf = (day: string): string => `${day.slice(0, 7)}-01`;
export function nextMonth(month: string): string {
  const d = new Date(`${month}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

function foldStatements(t: Twin, month: string) {
  const out = (c: string) => (c in t.other ? `CASE WHEN rn <= ${MONTH_ROWS} THEN ${c} ELSE ${lit(t.other[c]!)} END` : c);
  const counts = t.counts.map(([c]) => c);
  const attrs = t.attrs ?? [];
  const cols = ["site_id", "month", ...t.keys, ...attrs, ...counts];
  return [
    sql.raw(`DELETE FROM ${t.month} WHERE month = ${lit(month)}::date`),
    sql.raw(`
      INSERT INTO ${t.month} (${cols.join(", ")})
      WITH g AS (
        SELECT site_id, ${t.keys.join(", ")}${attrs.length ? `, ${attrs.map((a) => `min(${a}) AS ${a}`).join(", ")}` : ""}, ${t.counts.map(([c, ty]) => `sum(${c})::${ty} AS ${c}`).join(", ")}
        FROM ${t.day} WHERE day >= ${lit(month)}::date AND day < ${lit(nextMonth(month))}::date
        GROUP BY site_id, ${t.keys.join(", ")}
      ),
      r AS (SELECT g.*, row_number() OVER (PARTITION BY site_id ORDER BY ${counts[0]} DESC, ${t.keys.join(", ")}) AS rn FROM g)
      SELECT site_id, ${lit(month)}::date, ${t.keys.map((k) => `${out(k)} AS ${k}`).join(", ")}${attrs.length ? `, ${attrs.map((a) => `min(${out(a)}) AS ${a}`).join(", ")}` : ""},
             ${t.counts.map(([c, ty]) => `sum(${c})::${ty} AS ${c}`).join(", ")}
      FROM r GROUP BY ${["site_id", ...t.keys].map((_, i) => (i === 0 ? "1" : String(i + 2))).join(", ")}`),
  ];
}

export async function foldMonth(db: Db, month: string): Promise<void> {
  if (month !== monthOf(month)) throw new Error(`Not the first of a month: ${month}`);
  await db.transaction(async (tx) => {
    for (const t of TWINS) for (const s of foldStatements(t, month)) await tx.execute(s);
    await tx.execute(sql`INSERT INTO analytics_month_folds (month) VALUES (${month}::date) ON CONFLICT (month) DO UPDATE SET folded_at = now()`);
  });
}

export async function foldedMonths(dbx: DbOrTx, from: string, to: string): Promise<Set<string>> {
  const rows = await dbx.execute<{ month: string }>(sql`SELECT month::text AS month FROM analytics_month_folds WHERE month >= ${monthOf(from)}::date AND month <= ${to}::date`);
  return new Set([...rows].map((r) => r.month));
}

export function splitPeriod(from: string, to: string, folded: ReadonlySet<string>): { months: string[]; days: Array<[string, string]> } {
  const months: string[] = [];
  const days: Array<[string, string]> = [];
  let cursor = from;
  const dayBefore = (d: string) => new Date(new Date(`${d}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
  const push = (a: string, b: string) => {
    const last = days.at(-1);
    if (last && nextDay(last[1]) === a) last[1] = b;
    else days.push([a, b]);
  };
  while (cursor <= to) {
    const m = monthOf(cursor);
    const end = dayBefore(nextMonth(m));
    if (cursor === m && end <= to && folded.has(m)) {
      months.push(m);
      cursor = nextMonth(m);
      continue;
    }
    const stop = end < to ? end : to;
    push(cursor, stop);
    cursor = nextDay(stop);
  }
  return { months, days };
}
const nextDay = (d: string) => new Date(new Date(`${d}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);

export async function runFoldMonths(db: Db, now = new Date()): Promise<string[]> {
  const before = monthOf(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10));
  const missing = await db.execute<{ month: string }>(sql`
    SELECT DISTINCT date_trunc('month', day)::date::text AS month FROM site_page_days
    WHERE day < ${before}::date AND date_trunc('month', day)::date NOT IN (SELECT month FROM analytics_month_folds)`);
  const months = [...new Set([...[...missing].map((r) => r.month), before])].sort();
  for (const m of months) await foldMonth(db, m);
  return months;
}

export function nextFoldAt(now: Date): Date {
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 2, 15));
  return first > now ? first : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 2, 15));
}

export async function runFoldMonthsJob(jobId: string, db: Db = getDb(), now = new Date()): Promise<void> {
  await runFoldMonths(db, now).catch((err: unknown) => console.error("analytics: the month fold failed", err));
  await enqueueNextRun(db, "analytics.fold_months", jobId, nextFoldAt(now));
}

export async function enqueueFoldMonthsOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "analytics.fold_months", `analytics.fold_months:boot:${new Date().toISOString().slice(0, 13)}`);
}
