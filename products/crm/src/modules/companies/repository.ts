import { and, desc, eq, ilike, inArray, lte, or, sql as dsql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, deals, leads, pipelineStages, users } from "@/db/schema";
import { orderByColumn, resolveSort } from "@/lib/sort";
import type { CustomListQuery } from "@/modules/custom-fields/lists";
import { phoneMatches, phoneQuery } from "@/modules/search/phone";
import { companyPeople } from "./people";
import { listSites, type SiteRow } from "./sites";

// Per-row counts, defined once so the ORDER BY reuses the exact same expression
// as the SELECT (sort by Contacts / Open opportunities columns).
// A company's people, as its own page counts them (`getCompanyDetail`): everyone
// whose contact record is here, and everyone with a lead filed here. Counting the
// first alone put companies with a person under "No people yet" (audit).
const peopleOfCompany = dsql`(
  SELECT c.id FROM contacts c WHERE c.company_id = ${companies}.id
  UNION SELECT l.contact_id FROM leads l WHERE l.company_id = ${companies}.id AND l.contact_id IS NOT NULL
)`;
export const contactCountSql = dsql<number>`(SELECT count(*)::int FROM ${peopleOfCompany} people)`;
export const openDealsSql = dsql<number>`(
  SELECT count(*)::int FROM deals d WHERE d.company_id = ${companies}.id AND d.status = 'open'
)`;

/**
 * Look up a company by its canonical LinkedIn company URL — the dedup key for a
 * scraped company page (immune to name spelling: "Codefox FZ-LLC" vs "Codefox").
 * Not unique in the DB: dedup is lookup-then-decide, same doctrine as contacts.
 */
export async function findCompanyByLinkedin(db: DbOrTx, linkedinUrl: string) {
  const [row] = await db
    .select()
    .from(companies)
    .where(eq(companies.linkedinUrl, linkedinUrl))
    .limit(1);
  return row ?? null;
}

/** Whitelisted sortable columns for the companies list (server-side ORDER BY). */
const COMPANY_SORT_COLUMNS = {
  name: companies.name,
  contacts: contactCountSql,
  openDeals: openDealsSql,
  location: companies.location,
  createdAt: companies.createdAt,
  updatedAt: companies.updatedAt,
} as const;

type CompanySortKey = keyof typeof COMPANY_SORT_COLUMNS;

export interface CompanyListFilters {
  query?: string;
  hasOpenDeals?: boolean;
  /** Only the accounts nobody has put a person on yet. */
  withoutContacts?: boolean;
  region?: string;
  sort?: string;
  dir?: string;
  limit?: number;
  /** Rows to skip — the list pages page with this rather than raising the cap. */
  offset?: number;
  /** The board (Corwin): each group's first `cap` companies by the list's sort; see `ListLeadsFilters.group`. */
  group?: { key: SQL; cap: number };
  /** An admin's money and relation fields, from the address (`custom-fields/lists.ts`; Corwin). */
  custom?: CustomListQuery;
  /** The calendar (Corwin): only the rows whose date falls on the days drawn (`calendar/service.ts`). */
  within?: SQL;
}

interface CompanyListRow {
  company: typeof companies.$inferSelect;
  contactCount: number;
  openDeals: number;
  /** Its group on the board; absent elsewhere, so list_companies reads as it did. */
  groupKey?: string | null;
}

/** List companies with per-row contact + open-deal counts, filterable by a
 *  name/website/phone search and a has-open-deals toggle. Backs the list page
 *  and the CSV export. */
/** Shared by the list and the count, so the two can never disagree. */
function companyListWhere(filters: CompanyListFilters) {
  const conditions = [];
  if (filters.query) {
    const q = `%${filters.query.trim()}%`;
    const digits = phoneQuery(filters.query);
    conditions.push(
      or(
        ilike(companies.name, q),
        ilike(companies.website, q),
        ilike(companies.phone, q),
        // A switchboard number is stored however it was typed; companies carry
        // no normalized column, so both forms go against the digits.
        ...(digits ? phoneMatches(digits, [companies.phone]) : []),
      ),
    );
  }
  if (filters.region) conditions.push(eq(companies.location, filters.region));
  if (filters.hasOpenDeals) {
    conditions.push(
      dsql`EXISTS (SELECT 1 FROM deals d WHERE d.company_id = ${companies}.id AND d.status = 'open')`,
    );
  }
  if (filters.withoutContacts) {
    conditions.push(
      dsql`NOT EXISTS ${peopleOfCompany}`,
    );
  }
  conditions.push(...(filters.custom?.where ?? []));
  if (filters.within) conditions.push(filters.within);
  return conditions.length > 0 ? and(...conditions) : undefined;
}

export async function listCompanies(
  db: DbOrTx,
  filters: CompanyListFilters = {},
): Promise<CompanyListRow[]> {
  const where = companyListWhere(filters);

  const sort = resolveSort(
    Object.keys(COMPANY_SORT_COLUMNS) as CompanySortKey[],
    { sort: filters.sort, dir: filters.dir },
    { key: "createdAt", dir: "desc" },
  );

  const order = filters.custom?.order ?? orderByColumn(COMPANY_SORT_COLUMNS[sort.key], sort.dir, companies.id);
  const ranked = filters.group
    ? db
        .select({ id: companies.id, rn: dsql<number>`row_number() over (partition by ${filters.group.key} order by ${order})`.as("rn") })
        .from(companies)
        .where(where)
        .as("ranked")
    : null;

  const rows = await db
    .select({
      company: companies,
      contactCount: contactCountSql,
      openDeals: openDealsSql,
      groupKey: dsql<string | null>`${filters.group?.key ?? dsql`null`}`,
    })
    .from(companies)
    .where(
      ranked && filters.group
        ? and(where, inArray(companies.id, db.select({ id: ranked.id }).from(ranked).where(lte(ranked.rn, filters.group.cap))))
        : where,
    )
    .orderBy(order)
    .limit(filters.limit ?? 200)
    .offset(filters.offset ?? 0);
  return filters.group ? rows : rows.map(({ groupKey: _group, ...row }) => row);
}

/**
 * How many companies the same filters match.
 *
 * `listCompanies` returns a bare array capped at 200, and the Companies page
 * rendered `rows.length` as the count — so a workspace with 400 companies said
 * "200 companies" over a table of 200 and there was nothing to say the other
 * half existed. Its sibling repositories already return a `{ rows, total }`
 * pair; this is deliberately a separate function rather than a change to that
 * shape, because `listCompanies` has other callers (the CSV export and the MCP
 * `list_companies` tool) that want the array and would all have to be touched
 * to page ONE screen.
 */
export async function countCompanies(db: DbOrTx, filters: CompanyListFilters = {}): Promise<number> {
  const [row] = await db
    .select({ n: dsql<number>`count(*)::int` })
    .from(companies)
    .where(companyListWhere(filters));
  return row?.n ?? 0;
}

/** How many companies each group holds under the list's filters: the board's column counts (Corwin). */
export async function companyGroupCounts(db: DbOrTx, filters: CompanyListFilters, key: SQL) {
  return db
    .select({ key: dsql<string | null>`${key}`, n: dsql<number>`count(*)::int` })
    .from(companies)
    .where(companyListWhere(filters))
    .groupBy(dsql`1`);
}

/** The same aggregates, one row per value of a board's `key` (`g`): the totals under its columns (Corwin). */
export async function companyGroupTotals(db: DbOrTx, filters: CompanyListFilters, select: Record<string, SQL>, key: SQL) {
  return (await db.select({ g: dsql<string | null>`${key}`, ...select }).from(companies).where(companyListWhere(filters)).groupBy(dsql`1`)) as Record<string, unknown>[];
}

/** One row of aggregates under the list's filters: the totals under its columns (Corwin); see `leadTotals`. */
export async function companyTotals(db: DbOrTx, filters: CompanyListFilters, select: Record<string, SQL>) {
  const [row] = await db.select(select).from(companies).where(companyListWhere(filters));
  return (row ?? {}) as Record<string, unknown>;
}

interface CompanyListStats {
  withOpenDeals: number;
  withoutContacts: number;
  regions: number;
}

/**
 * The four figures over the Companies list, counted under the SAME filters as
 * the table below them — one `count(*) FILTER` pass rather than four queries.
 *
 * "Nobody on it" is the one an account list cannot answer by eye: a company
 * with no contacts is a row that looks exactly like every other row and is the
 * only kind nobody can work.
 */
export async function companyListStats(
  db: DbOrTx,
  filters: CompanyListFilters = {},
): Promise<CompanyListStats> {
  const [row] = await db
    .select({
      withOpenDeals: dsql<number>`(count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM deals d WHERE d.company_id = ${companies}.id AND d.status = 'open'
      )))::int`,
      withoutContacts: dsql<number>`(count(*) FILTER (WHERE NOT EXISTS ${peopleOfCompany}))::int`,
      // NULLIF: a blank Region is not a region, and counting it as one made
      // "Regions covered" one higher than the filter offers.
      regions: dsql<number>`count(DISTINCT NULLIF(${companies.location}, ''))::int`,
    })
    .from(companies)
    .where(companyListWhere(filters));
  return row ?? { withOpenDeals: 0, withoutContacts: 0, regions: 0 };
}

/**
 * Every opportunity filed under this company, newest first.
 *
 * The Companies table advertises an open-opportunity count per row and the
 * detail page never mentioned a deal, so the number sent you somewhere that
 * could not answer it. `listBoardDeals` takes no company filter (it is built
 * around a pipeline), so this is its own small query rather than a sixth
 * filter on that one.
 */
export async function dealsForCompany(db: DbOrTx, companyId: string) {
  return db
    .select({
      id: deals.id,
      title: deals.title,
      valueCentimes: deals.valueCentimes,
      currency: deals.currency,
      status: deals.status,
      createdAt: deals.createdAt,
      // Where each one stands, as the company page lists them.
      stageName: pipelineStages.name,
      expectedClose: deals.expectedClose,
      wonAt: deals.wonAt,
      lostAt: deals.lostAt,
    })
    .from(deals)
    .leftJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .where(eq(deals.companyId, companyId))
    .orderBy(desc(deals.createdAt));
}

/**
 * id + name only — the company `<select>` on the deal and lead detail pages.
 * Those were calling `listCompanies`, which carries every company column plus
 * the two correlated count subqueries: 500 rows of that on a deal, 200 on a
 * lead, for two strings each. Same filters, ordering and cap contract, so a
 * call site swaps one function name and gets the same list back.
 */
export async function listCompanyPickerOptions(
  db: DbOrTx,
  filters: CompanyListFilters = {},
): Promise<Array<{ id: string; name: string }>> {
  const sort = resolveSort(
    Object.keys(COMPANY_SORT_COLUMNS) as CompanySortKey[],
    { sort: filters.sort, dir: filters.dir },
    { key: "createdAt", dir: "desc" },
  );

  return db
    .select({ id: companies.id, name: companies.name })
    .from(companies)
    .where(companyListWhere(filters))
    .orderBy(orderByColumn(COMPANY_SORT_COLUMNS[sort.key], sort.dir, companies.id))
    .limit(filters.limit ?? 200)
    .offset(filters.offset ?? 0);
}

export interface CompanyPersonRef {
  id: string;
  name: string;
  jobTitle: string | null;
}

/** A person's face and ways to reach them, as the company page draws its people. */
interface CompanyPersonChannels {
  avatarUrl?: string | null;
  /** Mobile, else their own line, else the switchboard. */
  phone?: string | null;
  linkedinUrl?: string | null;
  doNotCall?: boolean;
}

export interface CompanyRelatedLead extends CompanyPersonChannels {
  createdAt: Date;
  leadId: string;
  contactId: string;
  personName: string;
  email: string | null;
  jobTitle: string | null;
  ownerName: string | null;
  status: typeof leads.$inferSelect.status;
}

export interface CompanyRelatedContact extends CompanyPersonChannels {
  createdAt: Date;
  contactId: string;
  personName: string;
  email: string | null;
  jobTitle: string | null;
}

interface CompanyDetail {
  company: typeof companies.$inferSelect;
  accountOwnerName: string | null;
  primaryContact: CompanyPersonRef | null;
  decisionMaker: CompanyPersonRef | null;
  people: ReturnType<typeof companyPeople>;
  relatedLeads: CompanyRelatedLead[];
  relatedContacts: CompanyRelatedContact[];
  /** The company's sites, each with the people attached to it. */
  sites: SiteRow[];
}

const personName = (first: string, last: string | null) => `${first} ${last ?? ""}`.trim();

const channelColumns = {
  avatarUrl: contacts.avatarUrl,
  phone: dsql<string | null>`coalesce(${contacts.phone}, ${contacts.directPhone}, ${contacts.hqPhone})`,
  linkedinUrl: contacts.linkedinUrl,
  doNotCall: contacts.doNotCall,
};

/** Backs the company detail page: the company row plus its account owner name,
 *  the designated Primary Contact / Decision-Maker (aliased contact joins), and
 *  the related-record list — every Lead and Contact linked to this company.
 *  Returns null when the company does not exist. */
export async function getCompanyDetail(db: DbOrTx, id: string): Promise<CompanyDetail | null> {
  const primary = alias(contacts, "primary_contact");
  const decision = alias(contacts, "decision_maker");

  const rows = await db
    .select({
      company: companies,
      accountOwnerName: users.name,
      primaryId: primary.id,
      primaryFirst: primary.firstName,
      primaryLast: primary.lastName,
      primaryJobTitle: primary.jobTitle,
      decisionId: decision.id,
      decisionFirst: decision.firstName,
      decisionLast: decision.lastName,
      decisionJobTitle: decision.jobTitle,
    })
    .from(companies)
    .leftJoin(users, eq(users.id, companies.accountOwnerId))
    .leftJoin(primary, eq(primary.id, companies.primaryContactId))
    .leftJoin(decision, eq(decision.id, companies.decisionMakerId))
    .where(eq(companies.id, id))
    .limit(1);

  const r = rows[0];
  if (!r) return null;

  const [leadRows, contactRows, siteRows] = await Promise.all([
    db
      .select({
        leadId: leads.id,
        createdAt: leads.createdAt,
        contactId: leads.contactId,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email,
        jobTitle: contacts.jobTitle,
        ownerName: users.name,
        status: leads.status,
        ...channelColumns,
      })
      .from(leads)
      .innerJoin(contacts, eq(contacts.id, leads.contactId))
      .leftJoin(users, eq(users.id, leads.ownerId))
      .where(eq(leads.companyId, id))
      .orderBy(desc(leads.createdAt)),
    db
      .select({
        contactId: contacts.id,
        createdAt: contacts.createdAt,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email,
        jobTitle: contacts.jobTitle,
        ...channelColumns,
      })
      .from(contacts)
      .where(eq(contacts.companyId, id))
      .orderBy(desc(contacts.createdAt)),
    listSites(db, { companyId: id }),
  ]);

  const relatedLeads = leadRows.map((l) => ({
    leadId: l.leadId,
    createdAt: l.createdAt,
    contactId: l.contactId,
    personName: personName(l.firstName, l.lastName),
    email: l.email,
    jobTitle: l.jobTitle,
    ownerName: l.ownerName,
    status: l.status,
    avatarUrl: l.avatarUrl,
    phone: l.phone,
    linkedinUrl: l.linkedinUrl,
    doNotCall: l.doNotCall,
  }));
  const relatedContacts = contactRows.map((c) => ({
    contactId: c.contactId,
    createdAt: c.createdAt,
    personName: personName(c.firstName, c.lastName),
    email: c.email,
    jobTitle: c.jobTitle,
    avatarUrl: c.avatarUrl,
    phone: c.phone,
    linkedinUrl: c.linkedinUrl,
    doNotCall: c.doNotCall,
  }));

  return {
    company: r.company,
    accountOwnerName: r.accountOwnerName,
    primaryContact: r.primaryId
      ? { id: r.primaryId, name: personName(r.primaryFirst!, r.primaryLast), jobTitle: r.primaryJobTitle }
      : null,
    decisionMaker: r.decisionId
      ? { id: r.decisionId, name: personName(r.decisionFirst!, r.decisionLast), jobTitle: r.decisionJobTitle }
      : null,
    relatedLeads,
    relatedContacts,
    people: companyPeople(relatedContacts, relatedLeads),
    sites: siteRows,
  };
}
