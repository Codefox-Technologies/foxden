import { sql, type SQL } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { revenueSettings } from "@/lib/db/schema";
import { linked } from "@/lib/fennec/state";
import { channelCase, loadChannels, touchColumns } from "./channels";
import { spentIn, thingNames } from "./costs";
import { MODELS, type Model } from "./credit";
import { creditAllDue } from "./credit-jobs";
import { dealsState } from "./deals";
import { objectNameSql } from "./people";
import { getRevenueSettings } from "./rules";
import { touchWords } from "./touch-words";
import { MODEL_WORDS, REVENUE_HONESTY, REVENUE_REFUSE } from "./words";

/**
 * Money stays in each deal's own currency, never summed across currencies. Periods are calendar periods in Fennec's
 * business time zone. A touch's channel is worked out from the rules as they are now. Test deals and deals Fennec no
 * longer has are in no figure.
 */

export const PERIODS = ["this_month", "this_quarter", "last_quarter", "this_year", "last_12_months"] as const;
export type Period = (typeof PERIODS)[number];
export const PERIOD_NAMES: Record<Period, string> = { this_month: "This month", this_quarter: "This quarter", last_quarter: "Last quarter", this_year: "This year", last_12_months: "Last 12 months" };
export const CREDIT_BY = ["channel", "source", "campaign", "content"] as const;
export type CreditBy = (typeof CREDIT_BY)[number];

export interface Money {
  minor: number;
  currency: string;
}

export interface RevenueScope {
  period: Period;
  month?: string | null;
  model?: Model | null;
  now?: Date;
  span?: { from: Date; to: Date; name: string } | null;
}

export interface Span {
  name: string;
  from: Date;
  to: Date;
  timeZone: string;
}

/** Who may see revenue: people who can manage, unless a manager widened it to everyone (Settings, Results). */
export async function mayReadRevenue(dbx: DbOrTx, user: User): Promise<boolean> {
  if (canManage(user)) return true;
  return (await getRevenueSettings(dbx)).revenueSeenBy === "everyone";
}

export async function revenueNotYet(dbx: DbOrTx): Promise<boolean> {
  return !linked() && !(await dealsState(dbx)).readAt;
}

export async function periodSpan(dbx: DbOrTx, scope: RevenueScope): Promise<Span> {
  const tz = (await dealsState(dbx)).timeZone ?? "UTC";
  if (scope.span) return { ...scope.span, timeZone: tz };
  const now = (scope.now ?? new Date()).toISOString();
  const local = sql`(${now}::timestamptz AT TIME ZONE ${tz})`;
  const at = (s: SQL) => sql`((${s}) AT TIME ZONE ${tz})`;
  let from: SQL;
  let to: SQL;
  let name: string;
  const month = scope.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(scope.month) ? scope.month : null;
  if (month) {
    from = at(sql`${`${month}-01`}::timestamp`);
    to = at(sql`${`${month}-01`}::timestamp + interval '1 month'`);
    name = new Date(`${month}-01T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  } else {
    const p = scope.period;
    name = PERIOD_NAMES[p];
    const start = p === "this_month" ? sql`date_trunc('month', ${local})` : p === "this_quarter" ? sql`date_trunc('quarter', ${local})` : p === "last_quarter" ? sql`date_trunc('quarter', ${local}) - interval '3 months'` : p === "this_year" ? sql`date_trunc('year', ${local})` : sql`date_trunc('day', ${local}) - interval '12 months' + interval '1 day'`;
    const end = p === "this_month" ? sql`date_trunc('month', ${local}) + interval '1 month'` : p === "this_quarter" ? sql`date_trunc('quarter', ${local}) + interval '3 months'` : p === "last_quarter" ? sql`date_trunc('quarter', ${local})` : p === "this_year" ? sql`date_trunc('year', ${local}) + interval '1 year'` : sql`date_trunc('day', ${local}) + interval '1 day'`;
    from = at(start);
    to = at(end);
  }
  const [row] = await dbx.execute<{ from: string; to: string }>(sql`SELECT (${from})::text AS from, (${to})::text AS to`);
  return { name, from: new Date(row!.from), to: new Date(row!.to), timeZone: tz };
}

/** The won deals that count, each with whether it was its company's first (a new customer). */
const WON = sql`
  SELECT d.*, (d.company_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM fennec_deals e WHERE e.company_id = d.company_id AND e.status = 'won' AND NOT e.is_test AND e.gone_at IS NULL
        AND (e.won_at < d.won_at OR (e.won_at = d.won_at AND e.id < d.id)))) AS new_customer
  FROM fennec_deals d WHERE d.status = 'won' AND d.won_at IS NOT NULL AND NOT d.is_test AND d.gone_at IS NULL`;

/** Money rows, Fennec's default currency first. */
export function inOrder<T extends { currency: string }>(rows: T[], lead: string | null): T[] {
  return [...rows].sort((a, b) => (a.currency === lead ? -1 : b.currency === lead ? 1 : a.currency.localeCompare(b.currency)));
}

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));

export interface RevenueOverview {
  period: Span;
  model: Model;
  modelWords: string;
  honesty: string;
  won: Array<Money & { deals: number }>;
  wonDeals: number;
  touched: Array<Money & { deals: number }>;
  touchedDeals: number;
  kinds: { brought: number; helped: number; none: number };
  noValue: number;
  newCustomers: number;
  /** What was spent in the period, pro-rated by days, per currency; empty: no spend entered. */
  spent: Money[];
  /** Of `spent`, per currency, what was read from ad platforms (the rest a person recorded); empty: none. */
  spentFromAds: Money[];
  /** Per currency: what was spent in it over the new customers marketing touched whose first deal was in it. */
  costPerNewCustomer: Array<Money & { newCustomers: number }>;
  daysToWon: number | null;
  path: { visits: number; signups: number; dealsOpened: number; won: number };
}

export async function revenueOverview(dbx: DbOrTx, scope: RevenueScope): Promise<RevenueOverview> {
  const settings = await getRevenueSettings(dbx);
  const model = scope.model ?? settings.defaultModel;
  const span = await periodSpan(dbx, scope);
  const lead = (await dealsState(dbx)).defaultCurrency;
  const f = span.from.toISOString();
  const t = span.to.toISOString();
  const money = await dbx.execute<{ currency: string; touched: boolean; minor: string | null; deals: number; no_value: number; new_customers: number }>(sql`
    WITH won AS (${WON})
    SELECT w.currency, coalesce(p.kind, 'none') <> 'none' AS touched, sum(w.value_minor)::text AS minor, count(*)::int AS deals,
           count(*) FILTER (WHERE w.value_minor IS NULL)::int AS no_value, count(*) FILTER (WHERE w.new_customer)::int AS new_customers
    FROM won w LEFT JOIN deal_paths p ON p.deal_id = w.id
    WHERE w.won_at >= ${f}::timestamptz AND w.won_at < ${t}::timestamptz GROUP BY 1, 2`);
  const won = new Map<string, Money & { deals: number }>();
  const touched = new Map<string, Money & { deals: number }>();
  const newIn = new Map<string, number>();
  let noValue = 0;
  let newCustomers = 0;
  for (const r of money) {
    const w = won.get(r.currency) ?? { minor: 0, currency: r.currency, deals: 0 };
    w.minor += num(r.minor);
    w.deals += r.deals;
    won.set(r.currency, w);
    if (r.touched) touched.set(r.currency, { minor: num(r.minor), currency: r.currency, deals: r.deals });
    noValue += r.no_value;
    newCustomers += r.new_customers;
    // What a new customer cost is over the new customers marketing touched, under every model.
    if (r.touched) newIn.set(r.currency, (newIn.get(r.currency) ?? 0) + r.new_customers);
  }
  const spentRows = await spentIn(dbx, span, "all");
  const spent = inOrder(spentRows.map((x) => ({ minor: x.minor, currency: x.currency })), lead);
  const spentFromAds = inOrder(spentRows.filter((x) => x.ads > 0).map((x) => ({ minor: x.ads, currency: x.currency })), lead);
  const [kinds] = await dbx.execute<{ brought: number; helped: number; none: number; days: string | null }>(sql`
    WITH won AS (${WON})
    SELECT count(*) FILTER (WHERE p.kind = 'brought')::int AS brought, count(*) FILTER (WHERE p.kind = 'helped')::int AS helped,
           count(*) FILTER (WHERE p.kind IS NULL OR p.kind = 'none')::int AS none,
           avg(extract(epoch FROM (w.won_at - p.first_at)) / 86400) FILTER (WHERE p.first_at IS NOT NULL)::text AS days
    FROM won w LEFT JOIN deal_paths p ON p.deal_id = w.id WHERE w.won_at >= ${f}::timestamptz AND w.won_at < ${t}::timestamptz`);
  const [path] = await dbx.execute<{ visits: number; signups: number; opened: number }>(sql`
    SELECT (SELECT coalesce(sum(arrivals), 0)::int FROM site_page_days WHERE day >= (${f}::timestamptz AT TIME ZONE 'UTC')::date AND day < (${t}::timestamptz AT TIME ZONE 'UTC')::date) AS visits,
           (SELECT count(*)::int FROM touches WHERE kind IN ('signup', 'referral') AND at >= ${f}::timestamptz AND at < ${t}::timestamptz) AS signups,
           (SELECT count(*)::int FROM fennec_deals WHERE NOT is_test AND gone_at IS NULL AND opened_at >= ${f}::timestamptz AND opened_at < ${t}::timestamptz) AS opened`);
  const wonDeals = [...won.values()].reduce((n, w) => n + w.deals, 0);
  return {
    period: span,
    model,
    modelWords: MODEL_WORDS[model],
    honesty: REVENUE_HONESTY,
    won: inOrder([...won.values()], lead),
    wonDeals,
    touched: inOrder([...touched.values()], lead),
    touchedDeals: [...touched.values()].reduce((n, w) => n + w.deals, 0),
    kinds: { brought: kinds!.brought, helped: kinds!.helped, none: kinds!.none },
    noValue,
    newCustomers,
    spent,
    spentFromAds,
    costPerNewCustomer: spent.filter((m) => (newIn.get(m.currency) ?? 0) > 0).map((m) => ({ minor: Math.round(m.minor / newIn.get(m.currency)!), currency: m.currency, newCustomers: newIn.get(m.currency)! })),
    daysToWon: kinds!.days === null ? null : Math.round(Number(kinds!.days)),
    path: { visits: path!.visits, signups: path!.signups, dealsOpened: path!.opened, won: wonDeals },
  };
}

export interface CreditRow {
  key: string;
  name: string;
  /** For content: the thing's kind and id. */
  thing: { kind: string; id: string } | null;
  credited: Money[];
  deals: number;
  /** Under the model: one decimal under linear. */
  newCustomers: number;
  touches: number;
  /** What was spent on it in the period (channel, campaign or thing), per currency; empty: no spend entered. */
  spent: Money[];
  /** Per currency it has both: spent over the new customers credited to it in that currency. */
  costPerNewCustomer: Money[];
  /** Per currency it has both: credited revenue for each 1 spent. */
  backPerSpent: Array<{ currency: string; ratio: number }>;
}

export async function revenueCredit(dbx: DbOrTx, scope: RevenueScope & { by: CreditBy }): Promise<{ period: Span; model: Model; by: CreditBy; rows: CreditRow[] }> {
  const settings = await getRevenueSettings(dbx);
  const model = scope.model ?? settings.defaultModel;
  const span = await periodSpan(dbx, scope);
  const lead = (await dealsState(dbx)).defaultCurrency;
  const set = await loadChannels(dbx);
  const key =
    scope.by === "channel" ? channelCase(set, touchColumns("t")) : scope.by === "source" ? sql`t.source` : scope.by === "campaign" ? sql`t.campaign` : sql`coalesce(t.object_kind || ':' || t.object_id, '')`;
  const rows = await dbx.execute<{ key: string; currency: string; minor: string | null; deals: number; new_customers: string; touches: number; object_kind: string | null; object_id: string | null; object_name: string | null }>(sql`
    WITH won AS (${WON}), credited AS (
      SELECT ${key} AS key, w.currency, c.value_minor, c.share, w.id AS deal_id, w.new_customer, t.object_kind, t.object_id, ${objectNameSql(sql`t.object_kind`, sql`t.object_id`)} AS object_name
      FROM deal_credit c JOIN won w ON w.id = c.deal_id JOIN touches t ON t.id = c.touch_id
      WHERE c.model = ${model} AND w.won_at >= ${span.from.toISOString()}::timestamptz AND w.won_at < ${span.to.toISOString()}::timestamptz
    )
    SELECT key, currency, sum(value_minor)::text AS minor, count(DISTINCT deal_id)::int AS deals,
           coalesce(sum(share) FILTER (WHERE new_customer), 0)::text AS new_customers, count(*)::int AS touches,
           min(object_kind) AS object_kind, min(object_id) AS object_id, min(object_name) AS object_name
    FROM credited GROUP BY key, currency`);
  const names = new Map(set.channels.map((c) => [c.id, c.name]));
  const byKey = new Map<string, CreditRow>();
  const newIn = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const row =
      byKey.get(r.key) ??
      ({
        key: r.key,
        name: scope.by === "channel" ? (names.get(r.key) ?? r.key) : scope.by === "content" ? (r.object_name ?? (r.key ? r.key : "No piece named")) : r.key || (scope.by === "source" ? "(no source)" : "(no campaign)"),
        thing: scope.by === "content" && r.object_kind && r.object_id ? { kind: r.object_kind, id: r.object_id } : null,
        credited: [],
        deals: 0,
        newCustomers: 0,
        touches: 0,
        spent: [],
        costPerNewCustomer: [],
        backPerSpent: [],
      } satisfies CreditRow);
    if (r.minor !== null) row.credited.push({ minor: Math.round(num(r.minor) * 100) / 100, currency: r.currency });
    row.deals += r.deals;
    row.newCustomers += num(r.new_customers);
    row.touches += r.touches;
    byKey.set(r.key, row);
    const per = newIn.get(r.key) ?? new Map<string, number>();
    per.set(r.currency, (per.get(r.currency) ?? 0) + num(r.new_customers));
    newIn.set(r.key, per);
  }
  // What was spent on each, pro-rated by days; a source has no costs of its own.
  if (scope.by !== "source") {
    const spent = await spentIn(dbx, span, scope.by);
    // A cost on a thing nobody credited yet is named as the credited ones are, never by its stored key.
    const things = scope.by === "content" ? await thingNames(dbx, spent.filter((sp) => sp.key.includes(":")).map((sp) => ({ kind: sp.key.split(":")[0]!, id: sp.key.split(":").slice(1).join(":") }))) : new Map<string, string>();
    for (const sp of spent) {
      if (!sp.key) continue;
      const row =
        byKey.get(sp.key) ??
        ({ key: sp.key, name: scope.by === "channel" ? (names.get(sp.key) ?? sp.key) : (things.get(sp.key) ?? sp.key), thing: scope.by === "content" ? { kind: sp.key.split(":")[0]!, id: sp.key.split(":").slice(1).join(":") } : null, credited: [], deals: 0, newCustomers: 0, touches: 0, spent: [], costPerNewCustomer: [], backPerSpent: [] } satisfies CreditRow);
      row.spent.push({ minor: sp.minor, currency: sp.currency });
      const customers = newIn.get(sp.key)?.get(sp.currency) ?? 0;
      if (customers > 0) row.costPerNewCustomer.push({ minor: Math.round(sp.minor / customers), currency: sp.currency });
      const back = row.credited.find((m) => m.currency === sp.currency);
      if (back && sp.minor > 0) row.backPerSpent.push({ currency: sp.currency, ratio: Math.round((back.minor / sp.minor) * 100) / 100 });
      byKey.set(sp.key, row);
    }
  }
  const out = [...byKey.values()].map((r) => ({ ...r, credited: inOrder(r.credited, lead), spent: inOrder(r.spent, lead), costPerNewCustomer: inOrder(r.costPerNewCustomer, lead), newCustomers: Math.round(r.newCustomers * 10_000) / 10_000 }));
  const leadMinor = (r: CreditRow) => r.credited.find((m) => m.currency === lead)?.minor ?? r.credited[0]?.minor ?? 0;
  out.sort((a, b) => leadMinor(b) - leadMinor(a) || b.deals - a.deals || a.name.localeCompare(b.name));
  return { period: span, model, by: scope.by, rows: out };
}

export interface WonDeal {
  id: string;
  title: string;
  companyName: string | null;
  wonAt: Date;
  value: Money | null;
  kind: "brought" | "helped" | "none";
  touches: number;
  first: { channel: string; words: string } | null;
  last: { channel: string; words: string } | null;
  leadSource: string | null;
  url: string;
  path: Array<{ id: number; at: Date; kind: string; source: string; medium: string; campaign: string; referrerHost: string; clickKind: string; objectName: string | null }>;
  firstId: number | null;
  lastId: number | null;
}

export async function listWonDeals(dbx: DbOrTx, scope: RevenueScope & { kind?: "brought" | "helped" | "none" | null; limit?: number; offset?: number }): Promise<{ period: Span; model: Model; deals: WonDeal[]; more: boolean }> {
  const settings = await getRevenueSettings(dbx);
  const model = scope.model ?? settings.defaultModel;
  const span = await periodSpan(dbx, scope);
  const limit = Math.min(Math.max(1, scope.limit ?? 50), 200);
  const offset = Math.max(0, scope.offset ?? 0);
  const set = await loadChannels(dbx);
  const names = new Map(set.channels.map((c) => [c.id, c.name]));
  const kindFilter = scope.kind ? (scope.kind === "none" ? sql`AND (p.kind IS NULL OR p.kind = 'none')` : sql`AND p.kind = ${scope.kind}`) : sql``;
  const rows = await dbx.execute<{ id: string; title: string; company_name: string | null; won_at: string; value_minor: string | null; currency: string; kind: string | null; touches: number | null; url: string; lead_source: string | null }>(sql`
    WITH won AS (${WON})
    SELECT w.id, w.title, w.company_name, w.won_at::text, w.value_minor::text, w.currency, p.kind, p.touches, w.url,
           (SELECT c.fennec_record->>'leadSource' FROM contacts c WHERE c.fennec_contact_id = w.contact_fennec_ids[1] LIMIT 1) AS lead_source
    FROM won w LEFT JOIN deal_paths p ON p.deal_id = w.id
    WHERE w.won_at >= ${span.from.toISOString()}::timestamptz AND w.won_at < ${span.to.toISOString()}::timestamptz ${kindFilter}
    ORDER BY w.won_at DESC, w.id LIMIT ${limit + 1} OFFSET ${offset}`);
  const page = rows.slice(0, limit);
  const ends = page.length
    ? await dbx.execute<{ deal_id: string; touch_id: number; first: boolean; channel: string; kind: string; source: string; medium: string; campaign: string; content: string; referrer_host: string; click_kind: string; object_kind: string | null; object_id: string | null; object_name: string | null; detail: Record<string, unknown> }>(sql`
        SELECT c.deal_id, c.touch_id, c.model = 'first' AS first, ${channelCase(set, touchColumns("t"))} AS channel, t.kind, t.source, t.medium, t.campaign, t.content, t.referrer_host, t.click_kind,
               t.object_kind, t.object_id, ${objectNameSql(sql`t.object_kind`, sql`t.object_id`)} AS object_name, t.detail
        FROM deal_credit c JOIN touches t ON t.id = c.touch_id
        WHERE c.model IN ('first', 'last') AND c.deal_id IN (SELECT value FROM json_array_elements_text(${JSON.stringify(page.map((r) => r.id))}::json))`)
    : [];
  const pathRows = page.length
    ? await dbx.execute<{ deal_id: string; id: number; at: string; kind: string; source: string; medium: string; campaign: string; referrer_host: string; click_kind: string; object_name: string | null }>(sql`
        SELECT c.deal_id, t.id, t.at::text, t.kind, t.source, t.medium, t.campaign, t.referrer_host, t.click_kind, ${objectNameSql(sql`t.object_kind`, sql`t.object_id`)} AS object_name
        FROM deal_credit c JOIN touches t ON t.id = c.touch_id
        WHERE c.model = 'linear' AND c.deal_id IN (SELECT value FROM json_array_elements_text(${JSON.stringify(page.map((r) => r.id))}::json)) ORDER BY t.at, t.id`)
    : [];
  const pathOf = (id: string) => pathRows.filter((p) => p.deal_id === id).map((p) => ({ id: Number(p.id), at: new Date(p.at), kind: p.kind, source: p.source, medium: p.medium, campaign: p.campaign, referrerHost: p.referrer_host, clickKind: p.click_kind, objectName: p.object_name }));
  const endId = (id: string, first: boolean) => {
    const e = ends.find((x) => x.deal_id === id && x.first === first);
    return e ? Number(e.touch_id) : null;
  };
  const end = (id: string, first: boolean) => {
    const e = ends.find((x) => x.deal_id === id && x.first === first);
    return e ? { channel: names.get(e.channel) ?? e.channel, words: touchWords({ kind: e.kind, source: e.source, medium: e.medium, campaign: e.campaign, referrerHost: e.referrer_host, clickKind: e.click_kind, objectName: e.object_name, detail: e.detail }) } : null;
  };
  return {
    period: span,
    model,
    more: rows.length > limit,
    deals: page.map((r) => ({
      id: r.id,
      title: r.title,
      companyName: r.company_name,
      wonAt: new Date(r.won_at),
      value: r.value_minor === null ? null : { minor: Number(r.value_minor), currency: r.currency },
      kind: (r.kind ?? "none") as WonDeal["kind"],
      touches: r.touches ?? 0,
      first: end(r.id, true),
      last: end(r.id, false),
      leadSource: r.kind && r.kind !== "none" ? null : r.lead_source,
      url: r.url,
      path: pathOf(r.id),
      firstId: endId(r.id, true),
      lastId: endId(r.id, false),
    })),
  };
}

export interface DealPathTouch {
  id: number;
  at: Date;
  contactId: string;
  source: string;
  medium: string;
  campaign: string;
  referrerHost: string;
  clickKind: string;
  personName: string;
  channel: string;
  words: string;
  kind: string;
  thing: { kind: string; id: string; name: string | null } | null;
  shares: Record<Model, { share: number; value: Money | null } | null>;
}

export interface DealPath {
  deal: { id: string; title: string; companyName: string | null; status: string; value: Money | null; openedAt: Date; wonAt: Date | null; signedAt: Date | null; url: string; isTest: boolean };
  kind: "brought" | "helped" | "none";
  firstAt: Date | null;
  lastAt: Date | null;
  people: Array<{ fennecId: string; contactId: string | null; name: string | null }>;
  touches: DealPathTouch[];
  leadSource: string | null;
  honesty: string;
}

export async function dealPath(dbx: DbOrTx, dealId: string): Promise<DealPath | null> {
  const [d] = await dbx.execute<{ id: string; title: string; company_name: string | null; status: string; value_minor: string | null; currency: string; opened_at: string; won_at: string | null; signed_at: string | null; url: string; is_test: boolean; contact_fennec_ids: string[]; kind: string | null; first_at: string | null; last_at: string | null }>(sql`
    SELECT d.id, d.title, d.company_name, d.status, d.value_minor::text, d.currency, d.opened_at::text, d.won_at::text, d.signed_at::text, d.url, d.is_test, d.contact_fennec_ids,
           p.kind, p.first_at::text, p.last_at::text
    FROM fennec_deals d LEFT JOIN deal_paths p ON p.deal_id = d.id WHERE d.id = ${dealId} AND d.gone_at IS NULL AND NOT d.is_test`);
  if (!d) return null;
  const people = await dbx.execute<{ id: string; fennec_contact_id: string; first_name: string | null; last_name: string | null; email: string; lead_source: string | null }>(sql`
    SELECT id, fennec_contact_id, first_name, last_name, email, fennec_record->>'leadSource' AS lead_source FROM contacts
    WHERE fennec_contact_id IN (SELECT value FROM json_array_elements_text(${JSON.stringify(d.contact_fennec_ids)}::json))`);
  const byFennec = new Map(people.map((p) => [p.fennec_contact_id, p]));
  const nameOf = (p: { first_name: string | null; last_name: string | null; email: string }) => [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email;
  const set = await loadChannels(dbx);
  const names = new Map(set.channels.map((c) => [c.id, c.name]));
  const credit = await dbx.execute<{ touch_id: number; model: Model; share: string; value_minor: string | null; at: string; contact_id: string; channel: string; kind: string; source: string; medium: string; campaign: string; content: string; referrer_host: string; click_kind: string; object_kind: string | null; object_id: string | null; object_name: string | null; detail: Record<string, unknown> }>(sql`
    SELECT c.touch_id, c.model, c.share::text, c.value_minor::text, t.at::text, t.contact_id, ${channelCase(set, touchColumns("t"))} AS channel, t.kind, t.source, t.medium, t.campaign, t.content,
           t.referrer_host, t.click_kind, t.object_kind, t.object_id, ${objectNameSql(sql`t.object_kind`, sql`t.object_id`)} AS object_name, t.detail
    FROM deal_credit c JOIN touches t ON t.id = c.touch_id WHERE c.deal_id = ${dealId} ORDER BY t.at, t.id`);
  const touches = new Map<number, DealPathTouch>();
  const byContact = new Map(people.map((p) => [p.id, p]));
  for (const c of credit) {
    const who = byContact.get(c.contact_id);
    const touch =
      touches.get(c.touch_id) ??
      ({
        id: c.touch_id,
        at: new Date(c.at),
        contactId: c.contact_id,
        source: c.source,
        medium: c.medium,
        campaign: c.campaign,
        referrerHost: c.referrer_host,
        clickKind: c.click_kind,
        personName: who ? nameOf(who) : "Someone on the deal",
        channel: names.get(c.channel) ?? c.channel,
        words: touchWords({ kind: c.kind, source: c.source, medium: c.medium, campaign: c.campaign, referrerHost: c.referrer_host, clickKind: c.click_kind, objectName: c.object_name, detail: c.detail }),
        kind: c.kind,
        thing: c.object_kind && c.object_id ? { kind: c.object_kind, id: c.object_id, name: c.object_name } : null,
        shares: { first: null, last: null, linear: null },
      } satisfies DealPathTouch);
    touch.shares[c.model] = { share: Number(c.share), value: c.value_minor === null ? null : { minor: Number(c.value_minor), currency: d.currency } };
    touches.set(c.touch_id, touch);
  }
  const primary = byFennec.get(d.contact_fennec_ids[0] ?? "");
  const kind = (d.kind ?? "none") as DealPath["kind"];
  return {
    deal: { id: d.id, title: d.title, companyName: d.company_name, status: d.status, value: d.value_minor === null ? null : { minor: Number(d.value_minor), currency: d.currency }, openedAt: new Date(d.opened_at), wonAt: d.won_at ? new Date(d.won_at) : null, signedAt: d.signed_at ? new Date(d.signed_at) : null, url: d.url, isTest: d.is_test },
    kind,
    firstAt: d.first_at ? new Date(d.first_at) : null,
    lastAt: d.last_at ? new Date(d.last_at) : null,
    people: d.contact_fennec_ids.map((fid) => {
      const p = byFennec.get(fid);
      return { fennecId: fid, contactId: p?.id ?? null, name: p ? nameOf(p) : null };
    }),
    touches: [...touches.values()].sort((a, b) => a.at.getTime() - b.at.getTime() || a.id - b.id),
    leadSource: kind === "none" ? (primary?.lead_source ?? null) : null,
    honesty: REVENUE_HONESTY,
  };
}

export interface ResultsRulesInput {
  lookback_days?: number;
  default_model?: Model;
  revenue_seen_by?: "managers" | "everyone";
}

export async function setResultsRules(db: Db, by: User, input: ResultsRulesInput): Promise<Refused | { set: true; lookbackDays: number; defaultModel: Model; revenueSeenBy: "managers" | "everyone" }> {
  if (!canManage(by)) return { error: REVENUE_REFUSE.manageRules };
  const patch: Partial<typeof revenueSettings.$inferInsert> = {};
  if (input.lookback_days !== undefined) {
    if (!Number.isInteger(input.lookback_days) || input.lookback_days < 30 || input.lookback_days > 730) return { error: REVENUE_REFUSE.lookback };
    patch.lookbackDays = input.lookback_days;
  }
  if (input.default_model !== undefined) {
    if (!MODELS.includes(input.default_model)) return { error: REVENUE_REFUSE.model };
    patch.defaultModel = input.default_model;
  }
  if (input.revenue_seen_by !== undefined) {
    if (input.revenue_seen_by !== "managers" && input.revenue_seen_by !== "everyone") return { error: REVENUE_REFUSE.seenBy };
    patch.revenueSeenBy = input.revenue_seen_by;
  }
  return db.transaction(async (tx) => {
    const was = await getRevenueSettings(tx);
    if (Object.keys(patch).length) await tx.update(revenueSettings).set(patch);
    const now = await getRevenueSettings(tx);
    // A new lookback changes which touches count: every won deal is credited again.
    if (now.lookbackDays !== was.lookbackDays) await creditAllDue(tx);
    if (Object.keys(patch).length) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "results.rules_changed", targetType: "settings", meta: { ...input } });
    return { set: true as const, lookbackDays: now.lookbackDays, defaultModel: now.defaultModel, revenueSeenBy: now.revenueSeenBy };
  });
}

export function thingHref(kind: string, id: string): string | null {
  const at: Record<string, string> = { campaign: "/campaigns/", journey: "/journeys/", page: "/pages/", form: "/forms/", post: "/posts/", blog_post: "/blog/" };
  if (at[kind]) return `${at[kind]}${encodeURIComponent(id)}`;
  if (kind === "short_link") return "/links";
  return null;
}
