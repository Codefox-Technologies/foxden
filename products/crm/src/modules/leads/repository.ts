import { leadReachedStagesSql, type LeadProgressStage } from "./progression-sql";
import { personAvatar } from "@/modules/contacts/avatar";
import { companyLogo } from "@/modules/brand-kit/logo";
import { and, desc, eq, ilike, inArray, lte, notExists, or, sql, sql as dsql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { activities, auditEvents, companies, contacts, contactSource, dealContacts, deals, discoveryMeetings, leads, users } from "@/db/schema";
import { orderByColumn, resolveSort } from "@/lib/sort";
import type { CustomListQuery } from "@/modules/custom-fields/lists";
import { phoneMatches, phoneQuery } from "@/modules/search/phone";
import { MAIL_SOURCES, sqlList } from "@/modules/activities/sources";
import { isTestLead } from "@/modules/test-records/service";
import { contactChannel, type ContactChannel } from "./constants";
import type { Lead } from "./service";
import { LEAD_INVENTORY_STAGES, type LeadInventoryStage } from "./inventory";
import { leadInventoryStageSql, leadRegionKey } from "./inventory-sql";
import type { DiscoveryStage } from "./discovery";
import { STAGE_KEY } from "./stage-roles";
import { stageSql } from "./stage-sql";
import { contactNameLike } from "@/modules/search/name";

/**
 * The latest call attempt, meeting or CRM-sent email, plus synced mail (`MAIL_SOURCES`), which is stored
 * as a `note`. Other notes, email opens and system rows do not count. `occurred_at <= now()`, because the
 * calendar sync files meetings up to 30 days ahead, and a booked meeting is not a touch yet. Computed per
 * row, so the CSV export opts out with `withLastContacted: false`.
 */
export function lastContactedAt(contactId: SQLWrapper) {
  return sql`(
  select max(a.occurred_at)
  from ${activities} a
  where a.contact_id = ${contactId}
    and a.occurred_at <= now()
    and (
      a.kind in ('call', 'meeting', 'email_sent')
      or (a.kind = 'note' and a.payload->>'source' in (${sql.raw(sqlList(MAIL_SOURCES))}))
    )
)`;
}
const lastContactedAtExpr = lastContactedAt(leads.contactId);

/**
 * A lead source as a slug, the way Settings stores an option. The column is free text, so put this on both
 * sides of a comparison. Anything that slugs to nothing ("", "-") is NULL, which is how "-" means "not
 * set" under `IS NOT DISTINCT FROM`. The pattern is literal text, never a bound parameter, so the
 * expression can sit in a SELECT and its GROUP BY. No index serves it; add an expression index near 100k
 * leads.
 */
export function leadSourceKey(value: SQLWrapper | string) {
  return sql`nullif(btrim(regexp_replace(lower(coalesce(${value}, '')), '[^a-z0-9]+', '_', 'g'), '_'), '')`;
}

const LEAD_SORT_COLUMNS = {
  name: contacts.firstName,
  jobTitle: contacts.jobTitle,
  // "Never" coalesces to the oldest instant, so it sorts as the most stale in both directions: orderByColumn
  // forces NULLS LAST.
  lastContacted: sql`coalesce(${lastContactedAtExpr}, '-infinity'::timestamptz)`,
  company: companies.name,
  source: leads.source,
  leadSource: leads.leadSource,
  vertical: leads.vertical,
  companySize: leads.companySize,
  status: leads.status,
  location: leads.location,
  owner: users.name,
  createdAt: leads.createdAt,
  updatedAt: leads.updatedAt,
} as const;

type LeadSortKey = keyof typeof LEAD_SORT_COLUMNS;

export interface LeadRow {
  lead: Lead;
  contactName: string;
  contactAvatarUrl: string | null;
  companyLogoUrl: string | null;
  jobTitle: string | null;
  lastContacted: string | null;
  email: string | null;
  phone: string | null;
  hqPhone: string | null;
  directPhone: string | null;
  /** `switchboard` = HQ line only, no person yet. */
  contactChannel: ContactChannel;
  linkedinUrl: string | null;
  companyName: string | null;
  ownerName: string | null;
  ownerAvatarUrl?: string | null;
  dealTitle: string | null;
  /**
   * Its own flag or its company's: left out of every number. The list still shows it, badged, so it can be
   * unflagged.
   */
  testRecord: boolean;
  /** `ListLeadsFilters.group`; null elsewhere. */
  groupKey?: string | null;
}

/**
 * New and Outreach attempted together: Fennec moves a lead to Outreach attempted on its own, so a list of
 * New alone would lose every lead somebody first tried.
 */
export const LEADS_TO_WORK = "to_work";
const TO_WORK_STATUSES: Lead["status"][] = [STAGE_KEY.start, STAGE_KEY.attempted];

export interface ListLeadsFilters {
  /** Or `LEADS_TO_WORK` for New and Outreach attempted together. */
  status?: Lead["status"] | typeof LEADS_TO_WORK;
  /** `contact_source`; any other value is no filter. */
  source?: string;
  /** Matched however it was typed, and "-" for the leads with none. See `leadSourceKey`. */
  leadSource?: string;
  ownerId?: string;
  region?: string;
  inventoryStage?: LeadInventoryStage;
  stageReached?: LeadProgressStage;
  realOnly?: boolean;
  /** `leads.partner_id`. */
  partnerId?: string;
  /** Every stage but the ones ticked "Worked on the Opportunities board" (`onBoardStagesSql`). */
  bucket?: boolean;
  query?: string;
  sort?: string;
  dir?: string;
  limit?: number;
  /** The list pages page with this rather than raising the cap. */
  offset?: number;
  /** Default true. A correlated lookup per row, which the CSV export does not need. */
  withLastContacted?: boolean;
  /**
   * The board: each group's first `cap` leads by the list's sort. `key` is an expression from
   * `boards/service.ts`, never input.
   */
  group?: { key: SQL; cap: number };
  /** Custom field filters, from the address (`custom-fields/lists.ts`). */
  custom?: CustomListQuery;
  /** The calendar: only the rows whose date falls on the days drawn (`calendar/service.ts`). */
  within?: SQL;
}

/**
 * Shared by the list and its breakdowns, or the stage strip would count differently from the table under
 * it.
 */
function leadConditions(filters: ListLeadsFilters) {
  const conditions = [];
  if (filters.stageReached) conditions.push(sql`${filters.stageReached}::text = ANY(${leadReachedStagesSql(leads.id)}::text[])`);
  if (filters.status === LEADS_TO_WORK) conditions.push(inArray(leads.status, TO_WORK_STATUSES));
  else if (filters.status) conditions.push(eq(leads.status, filters.status));
  // `source` is an enum column: a value outside it is no filter, or Postgres refuses the whole query.
  if (filters.source && (contactSource.enumValues as readonly string[]).includes(filters.source))
    conditions.push(eq(leads.source, filters.source as Lead["source"]));
  if (filters.leadSource)
    conditions.push(sql`${leadSourceKey(leads.leadSource)} IS NOT DISTINCT FROM ${leadSourceKey(filters.leadSource)}`);
  if (filters.ownerId) conditions.push(eq(leads.ownerId, filters.ownerId));
  if (filters.region) conditions.push(sql`${leadRegionKey(leads.location)} = ${leadRegionKey(filters.region)}`);
  if (filters.inventoryStage && LEAD_INVENTORY_STAGES.includes(filters.inventoryStage))
    conditions.push(sql`${leadInventoryStageSql(leads.id, leads.status)} = ${filters.inventoryStage}`);
  if (filters.realOnly) conditions.push(sql`NOT ${isTestLead(leads.id)}`);
  if (filters.partnerId) conditions.push(eq(leads.partnerId, filters.partnerId));
  if (filters.bucket) conditions.push(sql`${leads.status} NOT IN ${onBoardStagesSql}`);
  conditions.push(...(filters.custom?.where ?? []));
  if (filters.within) conditions.push(filters.within);
  if (filters.query) {
    const q = `%${filters.query}%`;
    // A missed call gives only a number, so pasting it here has to find the person.
    const digits = phoneQuery(filters.query);
    conditions.push(
      or(
        contactNameLike(q),
        ilike(contacts.email, q),
        ilike(companies.name, q),
        ...(digits
          ? phoneMatches(digits, [contacts.phone, contacts.directPhone, contacts.hqPhone], contacts.normalizedPhone)
          : []),
      ),
    );
  }
  return conditions;
}

export async function listLeads(
  db: DbOrTx,
  filters: ListLeadsFilters = {},
): Promise<{ rows: LeadRow[]; total: number }> {
  const conditions = leadConditions(filters);
  const where = conditions.length ? and(...conditions) : undefined;

  const sort = resolveSort(
    Object.keys(LEAD_SORT_COLUMNS) as LeadSortKey[],
    { sort: filters.sort, dir: filters.dir },
    { key: "createdAt", dir: "desc" },
  );

  const order = filters.custom?.order ?? orderByColumn(LEAD_SORT_COLUMNS[sort.key], sort.dir, leads.id);
  // One query for the whole board: each row's rank in its group, by the list's own order, and only the first
  // `cap` of each come back.
  const ranked = filters.group
    ? db
        .select({ id: leads.id, rn: sql<number>`row_number() over (partition by ${filters.group.key} order by ${order})`.as("rn") })
        .from(leads)
        .innerJoin(contacts, eq(contacts.id, leads.contactId))
        .leftJoin(companies, eq(companies.id, leads.companyId))
        .leftJoin(users, eq(users.id, leads.ownerId))
        .where(where)
        .as("ranked")
    : null;
  const rowsWhere = ranked && filters.group
    ? and(where, inArray(leads.id, db.select({ id: ranked.id }).from(ranked).where(lte(ranked.rn, filters.group.cap))))
    : where;

  const lastContactedAt =
    filters.withLastContacted === false
      ? sql<string | null>`null::text`
      : sql<
          string | null
        >`to_char(${lastContactedAtExpr} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

  // The count goes out alongside the rows, not behind them: the rows query is the slow one.
  const [rows, counted] = await Promise.all([
    db
      .select({
        lead: leads,
        contactAvatarUrl: contacts.avatarUrl,
        companyBrandKit: companies.brandKit,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        jobTitle: contacts.jobTitle,
        lastContactedAt,
        email: contacts.email,
        phone: contacts.phone,
        hqPhone: contacts.hqPhone,
        directPhone: contacts.directPhone,
        linkedinUrl: contacts.linkedinUrl,
        companyName: companies.name,
        ownerName: users.name,
        ownerEmail: users.email,
        dealTitle: deals.title,
        testRecord: sql<boolean>`${isTestLead(leads.id)}`,
        groupKey: sql<string | null>`${filters.group?.key ?? sql`null`}`,
      })
      .from(leads)
      .innerJoin(contacts, eq(contacts.id, leads.contactId))
      .leftJoin(companies, eq(companies.id, leads.companyId))
      .leftJoin(users, eq(users.id, leads.ownerId))
      .leftJoin(deals, eq(deals.id, leads.qualifiedDealId))
      .where(rowsWhere)
      .orderBy(order)
      .limit(filters.limit ?? 200)
      .offset(filters.offset ?? 0),
    // The row list is capped, so rows.length is not the count. The same joins the filters touch.
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(leads)
      .innerJoin(contacts, eq(contacts.id, leads.contactId))
      .leftJoin(companies, eq(companies.id, leads.companyId))
      .where(where),
  ]);

  return {
    total: counted[0]?.n ?? rows.length,
    rows: rows.map((r) => ({
      lead: r.lead,
      contactAvatarUrl: personAvatar(r.contactAvatarUrl, r.email),
      companyLogoUrl: companyLogo(r.companyBrandKit),
      contactName: `${r.firstName} ${r.lastName ?? ""}`.trim(),
      jobTitle: r.jobTitle,
      lastContacted: r.lastContactedAt,
      email: r.email,
      phone: r.phone,
      hqPhone: r.hqPhone,
      directPhone: r.directPhone,
      contactChannel: contactChannel(r),
      linkedinUrl: r.linkedinUrl,
      companyName: r.companyName,
      ownerName: r.ownerName,
      // The pages show it only while gravatar_photos is on.
      ownerAvatarUrl: personAvatar(null, r.ownerEmail, true),
      dealTitle: r.dealTitle,
      testRecord: r.testRecord,
      // Only on the board, so list_leads does not carry it.
      ...(filters.group ? { groupKey: r.groupKey } : {}),
    })),
  };
}

export async function leadGroupCounts(db: DbOrTx, filters: ListLeadsFilters, key: SQL) {
  const conditions = leadConditions(filters);
  return db
    .select({ key: sql<string | null>`${key}`, n: sql<number>`count(*)::int` })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .leftJoin(companies, eq(companies.id, leads.companyId))
    .where(conditions.length ? and(...conditions) : undefined)
    .groupBy(sql`1`);
}

/** Under the list's filters. `select` is built by `modules/totals`, never input. */
export async function leadTotals(db: DbOrTx, filters: ListLeadsFilters, select: Record<string, SQL>) {
  const conditions = leadConditions(filters);
  const [row] = await db
    .select(select)
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .leftJoin(companies, eq(companies.id, leads.companyId))
    .where(conditions.length ? and(...conditions) : undefined);
  return (row ?? {}) as Record<string, unknown>;
}

/** One row per value of a board's `key` (`g`): the totals under its columns. */
export async function leadGroupTotals(db: DbOrTx, filters: ListLeadsFilters, select: Record<string, SQL>, key: SQL) {
  const conditions = leadConditions(filters);
  return (await db
    .select({ g: sql<string | null>`${key}`, ...select })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .leftJoin(companies, eq(companies.id, leads.companyId))
    .where(conditions.length ? and(...conditions) : undefined)
    .groupBy(sql`1`)) as Record<string, unknown>[];
}

interface LeadCounts {
  /** Under every filter except the stage's. */
  byStatus: Record<string, number>;
  /** Under every filter except the source's. */
  bySource: Record<string, number>;
  /** Under the other filters, whatever stage. */
  total: number;
}

/**
 * Each breakdown drops its own filter and keeps the rest, so a row says what you land on when you click
 * it. `total` is the sum of the stage split.
 */
export async function leadCounts(db: DbOrTx, filters: ListLeadsFilters = {}): Promise<LeadCounts> {
  const n = sql<number>`count(*)::int`;
  // The same joins the filters reach into, or the strip and the table disagree.
  const from = (conditions: ReturnType<typeof leadConditions>) =>
    db
      .select({ status: leads.status, source: leads.source, n })
      .from(leads)
      .innerJoin(contacts, eq(contacts.id, leads.contactId))
      .leftJoin(companies, eq(companies.id, leads.companyId))
      .where(conditions.length ? and(...conditions) : undefined)
      .groupBy(leads.status, leads.source);

  const [statusRows, sourceRows] = await Promise.all([
    from(leadConditions({ ...filters, status: undefined })),
    from(leadConditions({ ...filters, source: undefined })),
  ]);

  const byStatus: Record<string, number> = {};
  for (const r of statusRows) byStatus[r.status] = (byStatus[r.status] ?? 0) + r.n;
  const bySource: Record<string, number> = {};
  for (const r of sourceRows) bySource[r.source] = (bySource[r.source] ?? 0) + r.n;

  return { byStatus, bySource, total: Object.values(byStatus).reduce((a, c) => a + c, 0) };
}

/** As a subquery. */
const onBoardStagesSql = sql`(SELECT oli.key FROM option_list_items oli WHERE oli.list = 'lead_stage' AND oli.on_board)`;

interface DiscoveryLead {
  id: string;
  status: DiscoveryStage;
  brandId: string;
  contactId: string;
  contactName: string;
  contactAvatarUrl: string | null;
  companyId: string | null;
  companyName: string | null;
  companyLogoUrl: string | null;
  ownerId: string | null;
  ownerName: string | null;
  ownerEmail: string | null;
  /** Its latest audited move into its stage, else when the lead was created. */
  stageEnteredAt: Date;
  /** Booked: the next meeting still to come. Sat: the meeting it sat, else when it was marked sat. */
  meetingAt: Date | null;
  /** Booked: the latest meeting whose time has passed with no outcome recorded (`unrecordedMeeting`'s rule). */
  awaitingOutcomeAt: Date | null;
  testRecord: boolean;
}

/**
 * The stages ticked "Worked on the Opportunities board", which the Leads bucket leaves out. Filtered as
 * the leads list is (`leadConditions`); a pipeline shows its own brand's. Capped like the board.
 */
export async function listDiscoveryLeads(
  db: DbOrTx,
  filters: Pick<ListLeadsFilters, "ownerId" | "source" | "query"> & { brandId?: string } = {},
  now = new Date(),
): Promise<DiscoveryLead[]> {
  const conditions = [
    ...leadConditions({ ownerId: filters.ownerId, source: filters.source, query: filters.query }),
    sql`${leads.status} IN ${onBoardStagesSql}`,
    filters.brandId ? eq(leads.brandId, filters.brandId) : undefined,
  ];
  const at = now.toISOString();
  const stageEnteredAt = sql<string>`coalesce((
    select max(a.created_at) from ${auditEvents} a
    where a.entity_type = 'lead' and a.entity_id = ${leads.id}
      and a.action = 'lead.stage_changed' and a.after->>'status' = ${leads.status}::text
  ), ${leads.createdAt})`;
  const meetingAt = sql<string | null>`case when ${leads.status} = ${stageSql("meeting_booked")} then (
    select min(m.scheduled_at) from ${discoveryMeetings} m
    where m.lead_id = ${leads.id} and m.outcome = 'upcoming' and m.scheduled_at > ${at}::timestamptz
  ) else coalesce((
    select max(m.scheduled_at) from ${discoveryMeetings} m where m.lead_id = ${leads.id} and m.outcome = 'sat'
  ), ${leads.discoveryCompletedAt}) end`;
  const awaitingOutcomeAt = sql<string | null>`case when ${leads.status} = ${stageSql("meeting_booked")} then (
    select max(m.scheduled_at) from ${discoveryMeetings} m
    where m.lead_id = ${leads.id} and m.decided_at is null and m.outcome in ('upcoming', 'not_recorded')
      and m.suggested_outcome is distinct from 'rescheduled' and m.scheduled_at <= ${at}::timestamptz
  ) end`;
  const rows = await db
    .select({
      id: leads.id,
      status: leads.status,
      brandId: leads.brandId,
      contactId: leads.contactId,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      contactAvatarUrl: contacts.avatarUrl,
      companyId: leads.companyId,
      companyName: companies.name,
      companyBrandKit: companies.brandKit,
      ownerId: leads.ownerId,
      ownerName: users.name,
      ownerEmail: users.email,
      stageEnteredAt,
      meetingAt,
      awaitingOutcomeAt,
      testRecord: sql<boolean>`${isTestLead(leads.id)}`,
    })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .leftJoin(companies, eq(companies.id, leads.companyId))
    .leftJoin(users, eq(users.id, leads.ownerId))
    .where(and(...conditions))
    .orderBy(desc(stageEnteredAt), desc(leads.id))
    .limit(500);
  const instant = (value: string | Date | null) => (value === null ? null : new Date(value));
  return rows.map((r) => ({
    id: r.id,
    status: r.status as DiscoveryStage,
    brandId: r.brandId,
    contactId: r.contactId,
    contactName: `${r.firstName} ${r.lastName ?? ""}`.trim() || r.email || "Unknown",
    contactAvatarUrl: personAvatar(r.contactAvatarUrl, r.email),
    companyId: r.companyId,
    companyName: r.companyName,
    companyLogoUrl: companyLogo(r.companyBrandKit),
    ownerId: r.ownerId,
    ownerName: r.ownerName,
    ownerEmail: r.ownerEmail,
    stageEnteredAt: new Date(r.stageEnteredAt),
    meetingAt: instant(r.meetingAt),
    awaitingOutcomeAt: instant(r.awaitingOutcomeAt),
    testRecord: r.testRecord,
  }));
}

export async function leadsForContact(
  db: DbOrTx,
  contactId: string,
): Promise<Array<{ id: string; status: Lead["status"]; source: Lead["source"]; createdAt: Date }>> {
  return db
    .select({
      id: leads.id,
      status: leads.status,
      source: leads.source,
      createdAt: leads.createdAt,
    })
    .from(leads)
    .where(eq(leads.contactId, contactId))
    .orderBy(desc(leads.createdAt));
}

/**
 * More than one lead can point at a deal, since attaching a person converts their lead onto it. Only one
 * originated it, so the attached ones are excluded by `deal_contacts`, and the rest is ordered.
 */
export async function getLeadByQualifiedDeal(
  db: DbOrTx,
  dealId: string,
): Promise<{
  id: string;
  message: string | null;
  source: Lead["source"];
  leadSource: string | null;
  createdAt: Date;
} | null> {
  const rows = await db
    .select({
      id: leads.id,
      message: leads.message,
      source: leads.source,
      // A deal has no column for its lead source, and the contact's is the person's.
      leadSource: leads.leadSource,
      createdAt: leads.createdAt,
    })
    .from(leads)
    .where(
      and(
        eq(leads.qualifiedDealId, dealId),
        notExists(
          db
            .select({ one: dsql`1` })
            .from(dealContacts)
            .where(and(eq(dealContacts.dealId, dealId), eq(dealContacts.leadId, leads.id))),
        ),
      ),
    )
    .orderBy(leads.createdAt)
    .limit(1);
  return rows[0] ?? null;
}

export async function getLeadDetail(db: DbOrTx, id: string): Promise<LeadRow | null> {
  const rows = await db
    .select({
      lead: leads,
      contactAvatarUrl: contacts.avatarUrl,
      companyBrandKit: companies.brandKit,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      jobTitle: contacts.jobTitle,
      lastContactedAt: sql<
        string | null
      >`to_char(${lastContactedAtExpr} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
      email: contacts.email,
      phone: contacts.phone,
      hqPhone: contacts.hqPhone,
      directPhone: contacts.directPhone,
      linkedinUrl: contacts.linkedinUrl,
      companyName: companies.name,
      ownerName: users.name,
      ownerEmail: users.email,
      dealTitle: deals.title,
      testRecord: sql<boolean>`${isTestLead(leads.id)}`,
    })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .leftJoin(companies, eq(companies.id, leads.companyId))
    .leftJoin(users, eq(users.id, leads.ownerId))
    .leftJoin(deals, eq(deals.id, leads.qualifiedDealId))
    .where(eq(leads.id, id))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  return {
    lead: r.lead,
    contactAvatarUrl: personAvatar(r.contactAvatarUrl, r.email),
    companyLogoUrl: companyLogo(r.companyBrandKit),
    contactName: `${r.firstName} ${r.lastName ?? ""}`.trim(),
    jobTitle: r.jobTitle,
    lastContacted: r.lastContactedAt,
    email: r.email,
    phone: r.phone,
    hqPhone: r.hqPhone,
    directPhone: r.directPhone,
    contactChannel: contactChannel(r),
    linkedinUrl: r.linkedinUrl,
    companyName: r.companyName,
    ownerName: r.ownerName,
    // The page shows it only while gravatar_photos is on.
    ownerAvatarUrl: personAvatar(null, r.ownerEmail, true),
    dealTitle: r.dealTitle,
    testRecord: r.testRecord,
  };
}
