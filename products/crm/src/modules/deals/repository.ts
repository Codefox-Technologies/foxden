import type { CustomListQuery } from "@/modules/custom-fields/lists";
import { and, desc, eq, ilike, or, sql as dsql, type SQL } from "drizzle-orm";
import { businessDateString } from "@/common/business-days";
import { businessTimeZone } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { orderByColumn, resolveSort } from "@/lib/sort";
import {
  brands,
  companies,
  contacts,
  contactSource,
  dealContacts,
  deals,
  pipelineStages,
  pipelines,
  users,
} from "@/db/schema";
import { isTestDeal } from "@/modules/test-records/service";
import { getSettings } from "@/modules/settings/registry";
import { partnerSharesSql } from "@/modules/partners/commission";
import { contactNameLike } from "@/modules/search/name";

export interface BoardFilters {
  pipelineSlug?: string;
  ownerId?: string;
  source?: string;
  query?: string;
  status?: "open" | "won" | "lost";
  stageSlug?: string;
  includeClosed?: boolean;
  /** Only deals credited to this partner (referral scheme). */
  partnerId?: string;
  /** The working queue: partner-introduced deals whose percentage isn't confirmed. */
  unconfirmedReferral?: boolean;
  /** Row cap — defaults to `BOARD_DEAL_LIMIT`. The CSV export raises it. */
  limit?: number;
  /** Rows to skip — the MCP `list_deals` pages with this; the board never does. */
  offset?: number;
  /** `list_deals`' date range (Corwin, `calendar/service.ts`). */
  within?: SQL;
  /** The opportunity's own fields, from the address or `list_deals` `fields` (`custom-fields/lists.ts`;). */
  custom?: CustomListQuery;
}

/**
 * Default cap for `listBoardDeals`. The board groups, totals and drags every
 * row it is handed client-side, so it caps rather than pages — but a cap the UI
 * doesn't mention is a header counting a slice of the pipeline as the whole of
 * it, so the deals page says so when it hits this (the same lesson as the leads
 * list's 200). Far above any real pipeline; it exists so one unbounded query
 * can't ship the entire deals table over the RSC wire.
 */
export const BOARD_DEAL_LIMIT = 1000;

export interface BoardDeal {
  id: string;
  title: string;
  valueCentimes: bigint | null;
  currency: string;
  status: "open" | "won" | "lost";
  stageId: string;
  stageName: string;
  stageSlug: string;
  stagePosition: number;
  stageIsWon: boolean;
  stageIsLost: boolean;
  stageEnteredAt: Date;
  pipelineId: string;
  pipelineName: string;
  pipelineSlug: string;
  brandId: string;
  brandName: string;
  contactId: string;
  contactName: string;
  contactLanguage: string;
  contactSource: string;
  contactEmail: string | null;
  contactPhone: string | null;
  companyId: string | null;
  companyName: string | null;
  ownerId: string | null;
  ownerName: string | null;
  idleDays: number;
  warmthScore: number;
  lastActivityAt: Date | null;
  expectedClose: string | null;
  /** Read by the calendar's other dates (Corwin). */
  agreedStartAt: Date | null;
  wonAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  // Win-Back Hub (#4): loss context surfaced on the closed-lost listing.
  lostReason: string | null;
  suggestedWinbackDate: string | null;
  lostAt: Date | null;
  /** A test record (its own flag or its company's): badged here, left out of every number. */
  testRecord: boolean;
  /** Its own fields' values, by key (Corwin). */
  customFields: Record<string, unknown>;
}

/** One query powering both the kanban board and the table view. */
/** The board's filters as one WHERE, shared by the rows and their count. */
function boardWhere(filters: BoardFilters, closedDays: number) {
  const conditions = [];
  if (filters.pipelineSlug) conditions.push(eq(pipelines.slug, filters.pipelineSlug));
  if (filters.ownerId) conditions.push(eq(deals.ownerId, filters.ownerId));
  // The contact's channel is an enum, and /deals?source=lusha used to answer
  // 500 ("invalid input value for enum"). Not a member, no filter — the rule the
  // contacts list keeps.
  if (filters.source && (contactSource.enumValues as readonly string[]).includes(filters.source))
    conditions.push(eq(contacts.source, filters.source as never));
  if (filters.stageSlug) conditions.push(eq(pipelineStages.slug, filters.stageSlug));
  if (filters.partnerId) conditions.push(eq(deals.partnerId, filters.partnerId));
  if (filters.unconfirmedReferral) {
    // Partner-introduced but the percentage isn't confirmed yet — the queue a
    // human works to agree each split (PRD §10).
    // A partner paid a fixed amount per won deal has none to agree (PART-12).
    conditions.push(dsql`${deals.partnerId} IS NOT NULL AND ${deals.partnerPctConfirmedAt} IS NULL AND ${partnerSharesSql(deals.partnerId)}`);
  }
  if (filters.status) {
    // An explicit status filter overrides the recent-closures default so
    // filtering won/lost surfaces the full history, not just the recent closures.
    conditions.push(eq(deals.status, filters.status));
  } else if (!filters.includeClosed && !filters.unconfirmedReferral) {
    // Keep terminal columns visible but only recent closures (the team's
    // `closed_on_board_days`, 30 by default;). Not for the referrals to
    // agree: a won one waits for its split however old it is.
    conditions.push(
      or(
        eq(deals.status, "open"),
        dsql`${deals.updatedAt} > now() - make_interval(days => ${closedDays}::int)`,
      ),
    );
  }
  if (filters.query) {
    const q = `%${filters.query.trim()}%`;
    conditions.push(
      or(
        ilike(deals.title, q),
        contactNameLike(q),
        ilike(companies.name, q),
      ),
    );
  }
  if (filters.within) conditions.push(filters.within);
  conditions.push(...(filters.custom?.where ?? []));
  return conditions.length > 0 ? and(...conditions) : undefined;
}

export async function listBoardDeals(
  db: DbOrTx,
  filters: BoardFilters = {},
): Promise<BoardDeal[]> {
  const { closedOnBoardDays } = await getSettings(db);
  const rows = await db
    .select({
      id: deals.id,
      title: deals.title,
      valueCentimes: deals.valueCentimes,
      currency: deals.currency,
      status: deals.status,
      stageId: deals.stageId,
      stageName: pipelineStages.name,
      stageSlug: pipelineStages.slug,
      stagePosition: pipelineStages.position,
      stageIsWon: pipelineStages.isWon,
      stageIsLost: pipelineStages.isLost,
      stageEnteredAt: deals.stageEnteredAt,
      pipelineId: pipelines.id,
      pipelineName: pipelines.name,
      pipelineSlug: pipelines.slug,
      brandId: brands.id,
      brandName: brands.name,
      contactId: contacts.id,
      contactFirstName: contacts.firstName,
      contactLastName: contacts.lastName,
      contactLanguage: contacts.preferredLanguage,
      contactSource: contacts.source,
      contactEmail: contacts.email,
      contactPhone: contacts.phone,
      companyId: deals.companyId,
      companyName: companies.name,
      ownerId: deals.ownerId,
      ownerName: users.name,
      idleDays: deals.idleDays,
      warmthScore: deals.warmthScore,
      lastActivityAt: deals.lastActivityAt,
      expectedClose: deals.expectedClose,
      agreedStartAt: deals.agreedStartAt,
      wonAt: deals.wonAt,
      createdAt: deals.createdAt,
      updatedAt: deals.updatedAt,
      lostReason: deals.lostReason,
      suggestedWinbackDate: deals.suggestedWinbackDate,
      lostAt: deals.lostAt,
      testRecord: dsql<boolean>`${isTestDeal(deals.id)}`,
      // The opportunity's own fields (Corwin), for the CSV export.
      customFields: deals.customFields,
    })
    .from(deals)
    .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .innerJoin(brands, eq(brands.id, pipelines.brandId))
    .innerJoin(contacts, eq(contacts.id, deals.contactId))
    .leftJoin(companies, eq(companies.id, deals.companyId))
    .leftJoin(users, eq(users.id, deals.ownerId))
    .where(boardWhere(filters, closedOnBoardDays))
    // id last so a page boundary is stable when two deals entered a stage together.
    .orderBy(desc(deals.stageEnteredAt), desc(deals.id))
    .limit(filters.limit ?? BOARD_DEAL_LIMIT)
    .offset(filters.offset ?? 0);

  return rows.map((r) => ({
    ...r,
    contactName: `${r.contactFirstName} ${r.contactLastName}`.trim(),
  }));
}

/** How many deals `listBoardDeals` would return with no cap — what a page is a page of. */
export async function countBoardDeals(db: DbOrTx, filters: BoardFilters = {}): Promise<number> {
  const { closedOnBoardDays } = await getSettings(db);
  const [row] = await db
    .select({ n: dsql<number>`count(*)::int` })
    .from(deals)
    .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .innerJoin(brands, eq(brands.id, pipelines.brandId))
    .innerJoin(contacts, eq(contacts.id, deals.contactId))
    .leftJoin(companies, eq(companies.id, deals.companyId))
    .where(boardWhere(filters, closedOnBoardDays));
  return Number(row?.n ?? 0);
}

interface DealDetail {
  deal: typeof deals.$inferSelect;
  contact: typeof contacts.$inferSelect;
  company: typeof companies.$inferSelect | null;
  stage: typeof pipelineStages.$inferSelect;
  pipeline: typeof pipelines.$inferSelect;
  brand: typeof brands.$inferSelect;
  owner: { id: string; name: string } | null;
  /** A test record: `deal.isTest` or its company's flag. */
  testRecord: boolean;
}

export async function getDealDetail(db: DbOrTx, id: string): Promise<DealDetail | null> {
  const rows = await db
    .select({
      deal: deals,
      contact: contacts,
      company: companies,
      stage: pipelineStages,
      pipeline: pipelines,
      brand: brands,
      ownerId: users.id,
      ownerName: users.name,
      testRecord: dsql<boolean>`${isTestDeal(deals.id)}`,
    })
    .from(deals)
    .innerJoin(contacts, eq(contacts.id, deals.contactId))
    .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .innerJoin(brands, eq(brands.id, pipelines.brandId))
    .leftJoin(companies, eq(companies.id, deals.companyId))
    .leftJoin(users, eq(users.id, deals.ownerId))
    .where(eq(deals.id, id))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    deal: row.deal,
    contact: row.contact,
    company: row.company,
    stage: row.stage,
    pipeline: row.pipeline,
    brand: row.brand,
    owner: row.ownerId ? { id: row.ownerId, name: row.ownerName ?? "" } : null,
    testRecord: row.testRecord,
  };
}

interface LostDealFilters {
  /** Free text over the opportunity title and its company name. */
  query?: string;
  ownerId?: string;
  /** One exact `lostReason`, as the breakdown above the table lists them. */
  reason?: string;
  pipelineSlug?: string;
  /** Closed lost within this many days. */
  withinDays?: number;
  /** Only the ones whose suggested win-back date has arrived or passed. */
  dueNow?: boolean;
  /**
   * The hub's tabs: `due` is a win-back date already passed or within
   * `WINBACK_DUE_DAYS`, `planned` one further out, `none` no date yet.
   */
  winback?: WinbackBucket;
  /** Lost in this business month, YYYY-MM: a press on the hub's month buckets. */
  lostMonth?: string;
  sort?: string | null;
  dir?: string | null;
  limit?: number;
  offset?: number;
}

/**
 * A suggested win-back date that has arrived, on the business calendar — the
 * today the hub marks each row overdue or due against (`todayIso`).
 * `current_date` is the Postgres session's, UTC, so in Dubai a date the row
 * already called today was not "due now" until 04:00.
 */
const winbackDue = () => dsql`${deals.suggestedWinbackDate} <= ${businessDateString()}::date`;

/**
 * How soon a win-back date counts as work rather than as a plan: the team's
 * `winback_due_days` (14 by default, roughly one sales cycle's notice, long
 * enough to book the call;), read by each query below.
 */
export const WINBACK_BUCKETS = ["due", "planned", "none"] as const;
type WinbackBucket = (typeof WINBACK_BUCKETS)[number];

const winbackIn = (bucket: WinbackBucket, dueDays: number) =>
  bucket === "none"
    ? dsql`${deals.suggestedWinbackDate} IS NULL`
    : dsql`${deals.suggestedWinbackDate} ${bucket === "due" ? dsql`<=` : dsql`>`} ${businessDateString()}::date + ${dueDays}::int`;

/** The business month a deal was lost in, as the month buckets key it. */
const lostMonthOf = () => dsql`to_char(${deals.lostAt} AT TIME ZONE ${businessTimeZone()}, 'YYYY-MM')`;

/**
 * The closed-lost set, as conditions on `deals` alone.
 *
 * The cross-table filters go through `IN (SELECT …)` rather than through the
 * joins the listing needs, so the count and the summary — which select nothing
 * from any other table — run the identical filter without carrying four joins
 * they have no use for. Every figure the hub prints is then measured over the
 * same set as the rows under it, which is the whole point of splitting them.
 */
function lostWhere(filters: LostDealFilters, dueDays: number) {
  const conditions = [eq(deals.status, "lost")];
  if (filters.ownerId) conditions.push(eq(deals.ownerId, filters.ownerId));
  if (filters.reason) conditions.push(eq(deals.lostReason, filters.reason));
  if (filters.pipelineSlug) {
    conditions.push(
      dsql`${deals.pipelineId} IN (SELECT ${pipelines.id} FROM ${pipelines} WHERE ${pipelines.slug} = ${filters.pipelineSlug})`,
    );
  }
  if (filters.withinDays) {
    conditions.push(dsql`${deals.lostAt} > now() - make_interval(days => ${filters.withinDays}::int)`);
  }
  if (filters.dueNow) conditions.push(winbackDue());
  if (filters.winback) conditions.push(winbackIn(filters.winback, dueDays));
  if (filters.lostMonth) conditions.push(dsql`${lostMonthOf()} = ${filters.lostMonth}`);
  if (filters.query) {
    const q = `%${filters.query.trim()}%`;
    conditions.push(
      or(
        ilike(deals.title, q),
        dsql`${deals.companyId} IN (SELECT ${companies.id} FROM ${companies} WHERE ${companies.name} ILIKE ${q})`,
      )!,
    );
  }
  return and(...conditions);
}

const LOST_SORT_COLUMNS = {
  // Value ranks WITHIN a currency and blocks the currencies together, the same
  // rule the board's own comparator follows: there is no rate here, so 100,000
  // AED must not be ranked above a 30,000 USD deal worth four times more.
  value: dsql`${deals.currency}, ${deals.valueCentimes}`,
  lostAt: deals.lostAt,
  winback: deals.suggestedWinbackDate,
  title: deals.title,
} as const;

type LostSortKey = keyof typeof LOST_SORT_COLUMNS;
const LOST_SORT_KEYS = Object.keys(LOST_SORT_COLUMNS) as LostSortKey[];

interface LostDeal {
  id: string;
  title: string;
  valueCentimes: bigint | null;
  currency: string;
  lostReason: string | null;
  suggestedWinbackDate: string | null;
  lostAt: Date | null;
  companyId: string | null;
  companyName: string | null;
  contactId: string;
  contactName: string;
  ownerId: string | null;
  ownerName: string | null;
  pipelineName: string;
  /** Everyone else on the opportunity (`deal_contacts`), beside its contact. */
  otherPeople: number;
  /** A test record: listed here, badged, and left out of the figures above the list. */
  testRecord: boolean;
}

/**
 * One page of the closed-lost history.
 *
 * Sorted by suggested win-back date ascending by default, unset sinking (see
 * `orderByColumn`), so the hub opens on the opportunities due for re-contact
 * rather than on whichever deal was lost most recently.
 */
export async function listLostDeals(
  db: DbOrTx,
  filters: LostDealFilters = {},
): Promise<LostDeal[]> {
  const { winbackDueDays } = await getSettings(db);
  const sort = resolveSort(
    LOST_SORT_KEYS,
    { sort: filters.sort, dir: filters.dir },
    { key: "winback", dir: "asc" },
  );
  const rows = await db
    .select({
      id: deals.id,
      title: deals.title,
      valueCentimes: deals.valueCentimes,
      currency: deals.currency,
      lostReason: deals.lostReason,
      suggestedWinbackDate: deals.suggestedWinbackDate,
      lostAt: deals.lostAt,
      companyId: deals.companyId,
      companyName: companies.name,
      contactId: contacts.id,
      contactFirstName: contacts.firstName,
      contactLastName: contacts.lastName,
      ownerId: deals.ownerId,
      ownerName: users.name,
      pipelineName: pipelines.name,
      otherPeople: dsql<number>`(SELECT count(*)::int FROM ${dealContacts} WHERE ${dealContacts.dealId} = ${deals.id})`,
      testRecord: dsql<boolean>`${isTestDeal(deals.id)}`,
    })
    .from(deals)
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .innerJoin(contacts, eq(contacts.id, deals.contactId))
    .leftJoin(companies, eq(companies.id, deals.companyId))
    .leftJoin(users, eq(users.id, deals.ownerId))
    .where(lostWhere(filters, winbackDueDays))
    .orderBy(orderByColumn(LOST_SORT_COLUMNS[sort.key], sort.dir, deals.id))
    .limit(filters.limit ?? 50)
    .offset(filters.offset ?? 0);

  return rows.map(({ contactFirstName, contactLastName, ...row }) => ({
    ...row,
    contactName: `${contactFirstName} ${contactLastName}`.trim(),
  }));
}

/** How many closed-lost opportunities the same filters match. */
export async function countLostDeals(
  db: DbOrTx,
  filters: LostDealFilters = {},
): Promise<number> {
  const { winbackDueDays } = await getSettings(db);
  const [row] = await db
    .select({ n: dsql<number>`count(*)::int` })
    .from(deals)
    .where(lostWhere(filters, winbackDueDays));
  return row?.n ?? 0;
}

/**
 * How many each of the hub's tabs would list, under every filter but the tab
 * itself. Counted as the list counts, test records included.
 */
export async function lostDealTabCounts(
  db: DbOrTx,
  filters: LostDealFilters = {},
): Promise<Record<"all" | WinbackBucket, number>> {
  const { winbackDueDays } = await getSettings(db);
  const [row] = await db
    .select({
      all: dsql<number>`count(*)::int`,
      due: dsql<number>`count(*) FILTER (WHERE ${winbackIn("due", winbackDueDays)})::int`,
      planned: dsql<number>`count(*) FILTER (WHERE ${winbackIn("planned", winbackDueDays)})::int`,
      none: dsql<number>`count(*) FILTER (WHERE ${winbackIn("none", winbackDueDays)})::int`,
    })
    .from(deals)
    .where(lostWhere({ ...filters, winback: undefined }, winbackDueDays));
  return row ?? { all: 0, due: 0, planned: 0, none: 0 };
}

interface LostDealSummary {
  total: number;
  /** Lost opportunities whose suggested win-back date has arrived or passed. */
  dueNow: number;
  byCurrency: Array<{ currency: string; valueCentimes: bigint; count: number }>;
  byReason: Array<{ reason: string | null; count: number }>;
  /** Every lost opportunity the reason breakdown was drawn over. */
  reasonTotal: number;
  /** How many distinct reasons exist, including the ones past `REASON_ROWS`. */
  reasonGroups: number;
  /** Closures per YYYY-MM over the team's `winback_trend_months` (12 by default), oldest first. */
  byMonth: Array<{ month: string; count: number }>;
}

const REASON_ROWS = 8;

/**
 * What the hub is looking at, in aggregate: how much was lost, how much of it
 * is due for re-contact, why it went, and when.
 *
 * Computed in the database over the whole filtered set rather than over the
 * page, because a header strip drawn from 50 rows of a 900-deal history is a
 * chart of the pager.
 *
 * The reason breakdown ignores the `reason` filter, and the months the
 * `lostMonth` one: each is this page's navigation, so it has to keep showing
 * the buckets you are NOT looking at. Drawn under its own filter it would be a
 * single bucket, and the way back to the others would be gone.
 *
 * A test deal is no loss (Bastian's PRD, section 5 rule 7): every figure here
 * leaves it out, while the list under them still shows it, badged.
 */
export async function lostDealSummary(
  db: DbOrTx,
  filters: LostDealFilters = {},
): Promise<LostDealSummary> {
  const { winbackDueDays, winbackTrendMonths } = await getSettings(db);
  const real = dsql`NOT ${isTestDeal(deals.id)}`;
  const where = and(lostWhere(filters, winbackDueDays), real);
  const [totals, reasons, months] = await Promise.all([
    db
      .select({
        currency: deals.currency,
        count: dsql<number>`count(*)::int`,
        // The driver hands a bigint sum back as a string; ::text keeps it at
        // the precision the money column is stored at rather than through a
        // float.
        valueCentimes: dsql<string>`coalesce(sum(${deals.valueCentimes}), 0)::text`,
        dueNow: dsql<number>`count(*) FILTER (WHERE ${winbackDue()})::int`,
      })
      .from(deals)
      .where(where)
      .groupBy(deals.currency),
    db
      .select({
        reason: deals.lostReason,
        count: dsql<number>`count(*)::int`,
        // Windowed over every group, so they survive the LIMIT below and the
        // page can name the tail it is not drawing instead of implying the
        // eight bars are all of it.
        allCount: dsql<number>`(sum(count(*)) OVER ())::int`,
        groups: dsql<number>`(count(*) OVER ())::int`,
      })
      .from(deals)
      .where(and(lostWhere({ ...filters, reason: undefined }, winbackDueDays), real))
      .groupBy(deals.lostReason)
      .orderBy(dsql`count(*) desc`)
      .limit(REASON_ROWS),
    db
      .select({
        // The business month, as the axis it is drawn on is: on the session's
        // UTC clock a deal lost in the first hours of a Dubai month counted
        // towards the month before.
        month: dsql<string>`${lostMonthOf()}`,
        count: dsql<number>`count(*)::int`,
      })
      .from(deals)
      .where(and(lostWhere({ ...filters, lostMonth: undefined }, winbackDueDays), real, dsql`${deals.lostAt} > now() - make_interval(months => ${winbackTrendMonths}::int)`))
      // By position: the zone is a bound parameter, and the expression written
      // out again would bind a second one Postgres cannot prove is the same.
      .groupBy(dsql`1`)
      .orderBy(dsql`1 asc`),
  ]);

  return {
    total: totals.reduce((sum, row) => sum + row.count, 0),
    dueNow: totals.reduce((sum, row) => sum + row.dueNow, 0),
    byCurrency: totals.map((row) => ({
      currency: row.currency,
      count: row.count,
      valueCentimes: BigInt(row.valueCentimes),
    })),
    byReason: reasons.map((row) => ({ reason: row.reason, count: row.count })),
    reasonTotal: reasons[0]?.allCount ?? 0,
    reasonGroups: reasons[0]?.groups ?? 0,
    byMonth: months,
  };
}
