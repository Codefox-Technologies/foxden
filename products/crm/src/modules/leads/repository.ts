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
 * A lead's most-recent OUTBOUND touch: the latest call attempt (connected or
 * not), meeting, or CRM-sent email, plus synced Gmail and Outlook messages,
 * which land as a `note` carrying a mail source (auto-sync → `gmail-sync` /
 * `outlook-sync`, manual import → `gmail-import` / `outlook-import`; the set is
 * `MAIL_SOURCES`). Manual/LinkedIn/WhatsApp notes, email-open events, and
 * lifecycle/system rows do NOT count. Correlated on the outer lead's contact;
 * `activities_contact_occurred_idx` backs the lookup.
 *
 * **`occurred_at <= now()`, because a booked meeting is not a touch yet.** The
 * Google Calendar sync records every event in a window that runs 30 days
 * FORWARD (`calendarSearchEvents`) as a `meeting` activity dated at the event's
 * start — correct data, and what puts an upcoming meeting on the timeline. But
 * `max()` over it answered the wrong question: book a discovery call for 2
 * September and, in August, the lead reported "last contacted 2 Sep". A date in
 * the future is the clearest possible signal that a column means something
 * other than what it says, and the column drives the working queue — a lead
 * nobody has actually spoken to looked freshly touched, and sorted like it.
 *
 * The bound goes here, on the read, not on the sync: the future row is right,
 * and this is the one place that reads it as the past.
 *
 * ponytail: computed per row — cheap at the 200-row list cap. The CSV export
 * (limit 50k) doesn't render the column, so it opts out via
 * `withLastContacted: false` rather than probing `activities` 50,000 times for
 * a value nobody reads.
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
/** The lead's, as above; the Partnership Leads list asks `lastContactedAt` of its own person. */
const lastContactedAtExpr = lastContactedAt(leads.contactId);

/**
 * A lead source as the bucket it belongs to: lower-cased, every run of anything
 * but a-z and 0-9 made one `_`, the ends trimmed, NULL when nothing is left —
 * the slug Settings stores an option as ("Trade Show" → trade_show). The column
 * is free text: the CSV import keeps "Lusha" where Lusha prospecting writes
 * "lusha", so comparing the raw text splits one source in two.
 *
 * It goes on BOTH sides of a comparison, column and value alike, so there is one
 * rule rather than a JavaScript slug and this one having to agree. Anything that
 * slugs to nothing ("", "-") is NULL, which is how "-" comes to mean "not set"
 * under `IS NOT DISTINCT FROM`. The pattern is literal text, never a bound
 * parameter, so the same expression can sit in a SELECT and its GROUP BY.
 *
 * ponytail: no index serves this expression, so the filter reads every lead the
 * other filters leave; fine at this scale. Add an expression index on it if a
 * workspace nears ~100k leads.
 */
export function leadSourceKey(value: SQLWrapper | string) {
  return sql`nullif(btrim(regexp_replace(lower(coalesce(${value}, '')), '[^a-z0-9]+', '_', 'g'), '_'), '')`;
}

/** Whitelisted sortable columns for the leads list (server-side ORDER BY). */
const LEAD_SORT_COLUMNS = {
  name: contacts.firstName,
  jobTitle: contacts.jobTitle,
  // NULL ("Never") coalesces to the oldest possible instant so it sorts as the
  // most stale in both directions (orderByColumn forces NULLS LAST, which would
  // otherwise float "Never" to the top on an ascending sort).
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
  /** Derived from the four channels: `switchboard` = HQ line only, no person yet. */
  contactChannel: ContactChannel;
  linkedinUrl: string | null;
  companyName: string | null;
  ownerName: string | null;
  ownerAvatarUrl?: string | null;
  dealTitle: string | null;
  /**
   * A test record, left out of every number: its own flag (`lead.isTest`) or
   * its company's. The list still shows it, badged, so it can be unflagged.
   */
  testRecord: boolean;
  /** Its group on the board (`ListLeadsFilters.group`); null elsewhere. */
  groupKey?: string | null;
}

/**
 * The leads list's default view: the leads still to be worked, New and Outreach
 * attempted. Fennec moves a lead to Outreach attempted on its own after the
 * first call or email, so a list that opened on New alone lost every lead the
 * moment somebody first tried them.
 */
export const LEADS_TO_WORK = "to_work";
const TO_WORK_STATUSES: Lead["status"][] = [STAGE_KEY.start, STAGE_KEY.attempted];

export interface ListLeadsFilters {
  /** One status, or `LEADS_TO_WORK` for New and Outreach attempted together. */
  status?: Lead["status"] | typeof LEADS_TO_WORK;
  /** The intake channel (`contact_source`); any other value is no filter. */
  source?: string;
  /**
   * Where the lead came from, matched however it was typed — "Sales Navigator"
   * finds "sales_navigator" — and "-" for the leads with none. See `leadSourceKey`.
   */
  leadSource?: string;
  ownerId?: string;
  region?: string;
  inventoryStage?: LeadInventoryStage;
  stageReached?: LeadProgressStage;
  realOnly?: boolean;
  /** The partner who introduced the enquiry — `leads.partner_id`. */
  partnerId?: string;
  /**
   * The Leads bucket only: every stage but the ones ticked "Worked on the
   * Opportunities board" (`onBoardStagesSql`, PROC-14), whose leads are worked there.
   */
  bucket?: boolean;
  query?: string;
  sort?: string;
  dir?: string;
  limit?: number;
  /** Rows to skip — the list pages page with this rather than raising the cap. */
  offset?: number;
  /**
   * Compute `lastContacted` (default true). The CSV export doesn't emit the
   * column, and the correlated lookup is per row — see `lastContactedAtExpr`.
   */
  withLastContacted?: boolean;
  /**
   * The board (Corwin): each group's first `cap` leads by the list's
   * sort, every row's group in `groupKey`. `key` is an expression from
   * `boards/service.ts`, never input.
   */
  group?: { key: SQL; cap: number };
  /** An admin's money and relation fields, from the address (`custom-fields/lists.ts`; Corwin). */
  custom?: CustomListQuery;
  /** The calendar (Corwin): only the rows whose date falls on the days drawn (`calendar/service.ts`). */
  within?: SQL;
}

/**
 * The WHERE the list and its breakdowns share. One spelling, because a stage
 * strip whose counts were filtered differently from the table under it would
 * send a rep to an empty page.
 */
function leadConditions(filters: ListLeadsFilters) {
  const conditions = [];
  if (filters.stageReached) conditions.push(sql`${filters.stageReached}::text = ANY(${leadReachedStagesSql(leads.id)}::text[])`);
  if (filters.status === LEADS_TO_WORK) conditions.push(inArray(leads.status, TO_WORK_STATUSES));
  else if (filters.status) conditions.push(eq(leads.status, filters.status));
  // `source` is an enum column, and a value outside it — a lead source typed
  // into the MCP filter, a hand-edited export URL — made Postgres throw "invalid
  // input value for enum" and failed the whole list. Not a member, no filter:
  // the rule the contacts list and this page's own `enumParam` already keep.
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
    // A callback starts from a number, not a name: a missed call gives you the
    // number and nothing else, so pasting it here has to find the person.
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

/** Leads bucket list with contact / company / owner / qualified-deal joins. */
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
  // One query for the whole board: a row's rank in its group, by the list's own
  // order, and only the first `cap` of each group come back.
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

  // The count doesn't need the rows, so it goes out alongside them rather than
  // behind them — the rows query is the slow one (five joins), so serializing
  // the count added its whole latency to every list render. Same shape as
  // `listContacts`.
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
    // True total for the header count — the row list is capped at the limit, so
    // rows.length would understate a large bucket. Same joins the filters touch.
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
      // Only on the board, so list_leads reads as it did.
      ...(filters.group ? { groupKey: r.groupKey } : {}),
    })),
  };
}

/** How many leads each group holds under the list's filters: the board's column counts (Corwin). */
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

/**
 * One row of aggregates over every lead the list's filters match: the totals
 * under its columns (Corwin). `select` is built by `modules/totals`,
 * never input.
 */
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

/** The same aggregates, one row per value of a board's `key` (`g`): the totals under its columns (Corwin). */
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
  /** Every stage with leads in it, under the filters EXCEPT the stage filter. */
  byStatus: Record<string, number>;
  /** Same, for the source filter. */
  bySource: Record<string, number>;
  /** Every lead the other filters match, whatever stage it is at. */
  total: number;
}

/**
 * The shape of the bucket: how the filtered leads split by stage and by source.
 *
 * Each breakdown drops its OWN filter and keeps the rest, which is what makes
 * the rows clickable — filtered to New, the strip still says how many are in
 * Contacted, and that number is what you land on. `total` is the sum of the
 * stage split rather than a third query.
 */
export async function leadCounts(db: DbOrTx, filters: ListLeadsFilters = {}): Promise<LeadCounts> {
  const n = sql<number>`count(*)::int`;
  // The same joins the filters reach into — a search for a company name has to
  // find the company here too, or the strip and the table disagree.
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

/** The keys of the lead stages worked on the Opportunities board (PROC-14), as a subquery. */
const onBoardStagesSql = sql`(SELECT oli.key FROM option_list_items oli WHERE oli.list = 'lead_stage' AND oli.on_board)`;

/** A lead at a stage worked on the Opportunities board, as the board shows it. */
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
 * The leads the Opportunities board holds in its first columns: the stages
 * ticked "Worked on the Opportunities board", which the Leads bucket leaves out. Search and
 * channel filter them as the leads list does (`leadConditions`); a pipeline
 * shows its own brand's. Capped like the board; there are a handful.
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

/** A contact's inbound leads, newest first (for the contact detail page). */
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
 * The lead a deal was qualified from, if any (reverse of qualified_deal_id).
 *
 * More than one lead can now point at a deal: attaching a second person to an
 * opportunity converts their lead onto it too. Only one of them ORIGINATED the
 * deal, and that is the one the "From lead" card means — so the attached ones are
 * excluded by their presence in `deal_contacts`, and what is left is ordered
 * rather than left to whatever the planner returns first.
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
      // The deal's own lead source: a deal has no column for it, and the
      // contact's is the person's (conversion never copies one onto it).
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

/**
 * Count leads, optionally by status (e.g. `new` for My Week's tile). A test
 * record is left out, as it is of every number; the list it links to shows it.
 */
export async function countLeads(db: DbOrTx, status?: Lead["status"]): Promise<number> {
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(status ? eq(leads.status, status) : undefined, sql`NOT ${isTestLead(leads.id)}`));
  return rows[0]?.n ?? 0;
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
