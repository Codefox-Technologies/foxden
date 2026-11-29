import {
  and,
  desc,
  eq,
  getTableColumns,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  notInArray,
  or,
  sql as dsql,
  type SQL,
} from "drizzle-orm";
import { businessMonth, businessWallClock } from "@/common/business-days";
import { companyAcronym, normalizeCompanyName } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import {
  companies,
  companyAliases,
  contacts,
  contactSource,
  dealContacts,
  deals,
} from "@/db/schema";
import { orderByColumn, resolveSort } from "@/lib/sort";
import type { CustomListQuery } from "@/modules/custom-fields/lists";
import { companyLogo } from "@/modules/brand-kit/logo";
import { getSettings } from "@/modules/settings/registry";
import { phoneMatches, phoneQuery } from "@/modules/search/phone";
import { isTestContact } from "@/modules/test-records/service";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { contactNameLike } from "@/modules/search/name";

/**
 * The trigram-similarity threshold, tunable WITHOUT a deploy.
 *
 * Kept as a named function because the dedup gate, the company-matching screen
 * and the MCP tool all ask for it by this name; the read itself (and the
 * fall-back-on-nonsense rule it used to hand-roll) now belongs to the settings
 * registry, so there is one mechanism for instance settings rather than two.
 */
export async function getCompanyMatchThreshold(db: DbOrTx): Promise<number> {
  return (await getSettings(db)).companyMatchThreshold;
}

/**
 * Company-name matching across the four layers, returning EVERY existing company
 * the name resolves to — not just the best — so near-duplicate company rows (e.g.
 * a "FNB" row and a "First National Bank" row that were never merged) are all
 * caught. Layers: (1) exact normalized name, (2) acronym in either direction,
 * (3) pg_trgm similarity ≥ threshold, (4) curated alias. Empty when the name is
 * new to us — which the dedup gate reads as "no company collision possible".
 */
export async function findMatchingCompanyIds(
  db: DbOrTx,
  name: string,
  threshold: number,
): Promise<string[]> {
  const norm = normalizeCompanyName(name);
  if (!norm) return [];
  const ids = new Set<string>();

  // Layer 1: exact normalized name.
  for (const c of await db
    .select({ id: companies.id })
    .from(companies)
    .where(eq(companies.normalizedName, norm)))
    ids.add(c.id);

  // Layer 2a: the input's acronym equals a stored normalized name
  // ("First National Bank" → "fnb" matches a company stored as "fnb").
  const acr = companyAcronym(name);
  if (acr) {
    for (const c of await db
      .select({ id: companies.id })
      .from(companies)
      .where(eq(companies.normalizedName, acr)))
      ids.add(c.id);
  }
  // Layer 2b: the input's normalized name equals a stored name's acronym
  // ("fnb" matches "first national bank"). Bounded to multi-word companies
  // sharing the first letter; acronym computed in-app.
  // ponytail: first-letter-prefix bound — a company whose first word is a
  //   stopword (rare) is missed here; the alias layer is the recorded fix.
  if (!norm.includes(" ")) {
    for (const c of await db
      .select({ id: companies.id, normalizedName: companies.normalizedName })
      .from(companies)
      .where(ilike(companies.normalizedName, `${norm[0]}% %`))) {
      if (companyAcronym(c.normalizedName) === norm) ids.add(c.id);
    }
  }

  // Layer 3: trigram similarity above the (tunable) threshold.
  // ponytail: the `similarity() >= threshold` form is a seq scan — a GIN
  //   gin_trgm_ops index only serves the `%`/ILIKE operators, not a bare
  //   similarity() compare. Chosen deliberately so the threshold stays tunable
  //   at query time (the `%` operator's threshold is a session GUC). Fine at a
  //   sales CRM's company count; if that table grows large, switch to
  //   `SET LOCAL pg_trgm.similarity_threshold = ${threshold}` + `normalized_name % ${norm}`
  //   inside the caller's transaction to get the index.
  for (const c of await db
    .select({ id: companies.id })
    .from(companies)
    .where(dsql`similarity(${companies.normalizedName}, ${norm}) >= ${threshold}`))
    ids.add(c.id);

  // Layer 4: curated alias (the input's normalized name recorded as an alias).
  for (const a of await db
    .select({ companyId: companyAliases.companyId })
    .from(companyAliases)
    .where(eq(companyAliases.alias, norm)))
    ids.add(a.companyId);

  return [...ids];
}

/** Same-name (case-insensitive) contacts within a set of companies — the
 * person+company duplicate probe. Empty companyIds → no query, no match. */
export async function findContactsByNameInCompanies(
  db: DbOrTx,
  firstNameLower: string,
  lastNameLower: string,
  companyIds: string[],
) {
  if (companyIds.length === 0) return [];
  return db
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      normalizedEmail: contacts.normalizedEmail,
      normalizedPhone: contacts.normalizedPhone,
    })
    .from(contacts)
    .where(
      and(
        isNull(contacts.archivedAt),
        inArray(contacts.companyId, companyIds),
        dsql`lower(trim(${contacts.firstName})) = ${firstNameLower}`,
        dsql`lower(trim(coalesce(${contacts.lastName}, ''))) = ${lastNameLower}`,
      ),
    )
    .limit(5);
}

/**
 * The lead statuses `openWorkingLead` does not count as open: the two that
 * close a lead. Every other stage is open, an admin's own among them (
 * migration 0146), so the SQL names the two rather than the rest. Named here,
 * because importing the leads service would close an import cycle (it reaches
 * this file through contacts/service and dedup); the owner test holds them to
 * the working stages.
 */
export const CLOSED_LEAD_STATUSES: readonly string[] = [STAGE_KEY.converted, STAGE_KEY.disqualified];

/** Whitelisted sortable columns for the contacts list (server-side ORDER BY). */
const CONTACT_SORT_COLUMNS = {
  name: contacts.firstName,
  company: companies.name,
  source: contacts.source,
  location: contacts.location,
  createdAt: contacts.createdAt,
  updatedAt: contacts.updatedAt,
} as const;

type ContactSortKey = keyof typeof CONTACT_SORT_COLUMNS;

export async function findByNormalizedIdentity(
  db: DbOrTx,
  normalizedEmail: string | null,
  normalizedPhone: string | null,
) {
  if (!normalizedEmail && !normalizedPhone) return null;
  const conditions = [];
  if (normalizedEmail) conditions.push(eq(contacts.normalizedEmail, normalizedEmail));
  if (normalizedPhone) conditions.push(eq(contacts.normalizedPhone, normalizedPhone));
  const rows = await db
    .select()
    .from(contacts)
    .where(conditions.length === 1 ? conditions[0] : or(...conditions))
    .limit(1);
  return rows[0] ?? null;
}

/** Look up a contact by (canonical) LinkedIn URL — the capture flow's dedup probe.
 * Exact match; new captures store the canonicalized URL so future dedup lines up. */
export async function findContactByLinkedin(db: DbOrTx, linkedinUrl: string) {
  if (!linkedinUrl) return null;
  const rows = await db
    .select()
    .from(contacts)
    .where(eq(contacts.linkedinUrl, linkedinUrl))
    .limit(1);
  return rows[0] ?? null;
}

export async function findCompanyByNormalizedName(db: DbOrTx, normalizedName: string) {
  const rows = await db
    .select()
    .from(companies)
    .where(eq(companies.normalizedName, normalizedName))
    .limit(1);
  if (rows[0]) return rows[0];

  // Then the curated aliases. Settings -> Company matching calls this "the
  // curated map of a name to the company it means", and until now only the
  // duplicate-REJECTION path (findMatchingCompanyIds) honoured it -- so an
  // admin could record "Peak Holdings means Peak Logistics", import a list
  // spelling it that way, and still get a second company created here, which
  // is the exact outcome the alias was recorded to prevent.
  const [alias] = await db
    .select({ companyId: companyAliases.companyId })
    .from(companyAliases)
    .where(eq(companyAliases.alias, normalizedName))
    .limit(1);
  if (!alias) return null;
  const [aliased] = await db
    .select()
    .from(companies)
    .where(eq(companies.id, alias.companyId))
    .limit(1);
  return aliased ?? null;
}

/**
 * Who the Contacts list shows (PLAT-06, Corwin): the people on an
 * opportunity (Bastian's go-live #3, what every list opens on) or everyone,
 * leads too. In the address as `people=everyone`, so a saved view keeps it.
 */
export const CONTACT_PEOPLE = ["opportunity", "everyone"] as const;
export type ContactPeople = (typeof CONTACT_PEOPLE)[number];
export const contactPeople = (value: unknown): ContactPeople => (value === "everyone" ? "everyone" : "opportunity");

export interface ContactListFilters {
  query?: string;
  source?: string;
  language?: string;
  companyId?: string;
  region?: string;
  hasOpenDeals?: boolean;
  includeArchived?: boolean;
  /** Archived people only: the Contacts list's Archived tab. */
  archivedOnly?: boolean;
  // Bastian (go-live #3): a person is a "Contact" only once converted into an
  // Opportunity (i.e. they have a deal). When set, the list shows only converted
  // people; everyone else stays a Lead. Derived — no status column.
  converted?: boolean;
  sort?: string;
  dir?: string;
  limit?: number;
  offset?: number;
  /** The board (Corwin): each group's first `cap` people by the list's sort; see `ListLeadsFilters.group`. */
  group?: { key: SQL; cap: number };
  /** An admin's money and relation fields, from the address (`custom-fields/lists.ts`; Corwin). */
  custom?: CustomListQuery;
  /** The calendar (Corwin): only the rows whose date falls on the days drawn (`calendar/service.ts`). */
  within?: SQL;
}

/**
 * Name + company for the contact `<select>` on the new-opportunity form. That
 * picker was calling `listContacts`: every contact column, a per-row correlated
 * open-deal count and a second full `count(*)`, 500 rows of it, to render two
 * strings each inside a modal most visits never open. Same filter, order and
 * cap as the call it replaced.
 */
export async function listContactOptions(db: DbOrTx) {
  return db
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      companyName: companies.name,
    })
    .from(contacts)
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(isNull(contacts.archivedAt))
    .orderBy(desc(contacts.createdAt))
    .limit(500);
}

/** Shared by the list, its count and its stat row, so the three can never
 *  disagree about what "matching these filters" means. */
/**
 * The person is on an opportunity: one they head, or one they are attached to,
 * as a second person converted into an existing opportunity is (`dealsForContact`
 * reads both). Heading only, the Contacts list left Fairview Promotions' second
 * person out while their own page showed the opportunity (audit).
 */
const onOpportunity = (open: boolean) => dsql`EXISTS (
  SELECT 1 FROM deals d WHERE (d.contact_id = ${contacts}.id
    OR d.id IN (SELECT dc.deal_id FROM deal_contacts dc WHERE dc.contact_id = ${contacts}.id))${open ? dsql` AND d.status = 'open'` : dsql``}
)`;

function contactListWhere(filters: ContactListFilters) {
  const conditions = [];
  if (filters.archivedOnly) conditions.push(isNotNull(contacts.archivedAt));
  else if (!filters.includeArchived) conditions.push(isNull(contacts.archivedAt));
  // Guard the enum columns: an unvalidated free-text source (MCP tool,
  // export query string) that isn't a real enum member would make Postgres throw
  // "invalid input value for enum" — so ignore a non-member value instead.
  if (filters.source && (contactSource.enumValues as readonly string[]).includes(filters.source))
    conditions.push(eq(contacts.source, filters.source as never));
  // The language is text since migration 0205 (PLAT-15): any key filters.
  if (filters.language) conditions.push(eq(contacts.preferredLanguage, filters.language));
  if (filters.companyId) conditions.push(eq(contacts.companyId, filters.companyId));
  if (filters.region) conditions.push(eq(contacts.location, filters.region));
  if (filters.hasOpenDeals) conditions.push(onOpportunity(true));
  // "Converted" = has ever had an Opportunity (any deal, open or closed). Once
  // converted a person stays a Contact permanently.
  if (filters.converted) conditions.push(onOpportunity(false));
  conditions.push(...(filters.custom?.where ?? []));
  if (filters.query) {
    const q = `%${filters.query.trim()}%`;
    // A number typed here used to have to match the Mobile column character for
    // character, so "+27820007316" missed "082 000 7316" and never looked at
    // Direct or HQ at all.
    const digits = phoneQuery(filters.query);
    conditions.push(
      or(
        contactNameLike(q),
        ilike(contacts.email, q),
        ilike(contacts.phone, q),
        ...(digits
          ? phoneMatches(digits, [contacts.phone, contacts.directPhone, contacts.hqPhone], contacts.normalizedPhone)
          : []),
      ),
    );
  }
  if (filters.within) conditions.push(filters.within);

  return conditions.length > 0 ? and(...conditions) : undefined;
}

interface ContactListStats {
  /** Everyone not archived: the All tab. */
  all: number;
  withOpenDeals: number;
  archived: number;
  /** Of `all`. */
  addedThisMonth: number;
}

/**
 * The counts on the Contacts list's tabs and under its heading, taken under
 * the list's filters except the tabs' own (open opportunity, archived), so
 * each tab says how many it would show before it is pressed. One scan, every
 * count a FILTER over the same rows the table is drawn from.
 */
export async function contactListStats(
  db: DbOrTx,
  filters: ContactListFilters = {},
): Promise<ContactListStats> {
  // Business midnight on the 1st. `date_trunc('month', now())` was the Postgres
  // session's UTC month, which left a contact added in the first four hours of
  // a Dubai month out of "this month" and counted one added in the last hours
  // of a Los Angeles month into the next.
  const monthStart = businessWallClock(`${businessMonth()}-01`, "00:00").toISOString();
  const live = dsql`${contacts.archivedAt} IS NULL`;
  const [row] = await db
    .select({
      all: dsql<number>`(count(*) FILTER (WHERE ${live}))::int`,
      withOpenDeals: dsql<number>`(count(*) FILTER (WHERE ${live} AND ${onOpportunity(true)}))::int`,
      archived: dsql<number>`(count(*) FILTER (WHERE ${contacts.archivedAt} IS NOT NULL))::int`,
      addedThisMonth: dsql<number>`(count(*) FILTER (
        WHERE ${live} AND ${contacts.createdAt} >= ${monthStart}::timestamptz
      ))::int`,
    })
    .from(contacts)
    .where(contactListWhere({ ...filters, hasOpenDeals: false, archivedOnly: false, includeArchived: true }));
  return row ?? { all: 0, withOpenDeals: 0, archived: 0, addedThisMonth: 0 };
}

interface ContactBreakdowns {
  bySource: Record<string, number>;
  byRegion: Record<string, number>;
}

/**
 * Contacts by source and by region under the SAME filters as the list, each
 * breakdown blind to its own facet — the rule `leadCounts` documents: a source
 * count that also filtered by source leaves every other source at nothing.
 * The Contacts list prints them beside its Filter menu's Channel and Region
 * options.
 */
export async function contactBreakdowns(
  db: DbOrTx,
  filters: ContactListFilters = {},
): Promise<ContactBreakdowns> {
  const n = dsql<number>`count(*)::int`;
  const [sourceRows, regionRows] = await Promise.all([
    db
      .select({ k: contacts.source, n })
      .from(contacts)
      .where(contactListWhere({ ...filters, source: undefined }))
      .groupBy(contacts.source),
    db
      .select({ k: contacts.location, n })
      .from(contacts)
      .where(contactListWhere({ ...filters, region: undefined }))
      .groupBy(contacts.location),
  ]);

  const bySource: Record<string, number> = {};
  for (const r of sourceRows) if (r.k) bySource[r.k] = (bySource[r.k] ?? 0) + r.n;
  const byRegion: Record<string, number> = {};
  // A blank location is not a region, and the Region filter offers none.
  for (const r of regionRows) if (r.k) byRegion[r.k] = (byRegion[r.k] ?? 0) + r.n;
  return { bySource, byRegion };
}

/**
 * The companies offered by the Contacts filter.
 *
 * Capped, and limited to companies whose people the list actually shows, so
 * picking one is never a guaranteed "Nothing matches these filters".
 */
export async function listContactCompanyOptions(db: DbOrTx, limit = 200, people: ContactPeople = "opportunity") {
  return db
    .selectDistinct({ id: companies.id, name: companies.name })
    .from(companies)
    .innerJoin(contacts, eq(contacts.companyId, companies.id))
    .where(
      and(
        isNull(contacts.archivedAt),
        // Everyone on the list: every company someone works at.
        people === "opportunity" ? onOpportunity(false) : undefined,
      ),
    )
    .orderBy(companies.name)
    .limit(limit);
}

/** A person's open opportunities, headed or attached: the list's Open deals column and its total. */
export const contactOpenDealsSql = dsql<number>`(
  SELECT count(*)::int FROM deals d
  WHERE (d.contact_id = ${contacts}.id
    OR d.id IN (SELECT dc.deal_id FROM deal_contacts dc WHERE dc.contact_id = ${contacts}.id))
    AND d.status = 'open'
)`;

/**
 * A person has no owner column. Who owns them is whoever owns the
 * relationship, as the contact page and missed-call routing decide it: their
 * open opportunity's owner (`openDealForContact`: one they head before one
 * they are attached to, then the oldest), else their open lead's
 * (`openWorkingLead`: the newest).
 */
export const contactOwnerSql = dsql<string | null>`COALESCE(
  (SELECT d.owner_id FROM deals d
    WHERE d.status = 'open' AND (d.contact_id = ${contacts}.id
      OR d.id IN (SELECT dc.deal_id FROM deal_contacts dc WHERE dc.contact_id = ${contacts}.id))
    ORDER BY (d.contact_id = ${contacts}.id) DESC, d.created_at
    LIMIT 1),
  (SELECT l.owner_id FROM leads l
    WHERE l.contact_id = ${contacts}.id AND ${notInArray(dsql`l.status`, [...CLOSED_LEAD_STATUSES])}
    ORDER BY l.created_at DESC
    LIMIT 1)
)`;

export async function listContacts(db: DbOrTx, filters: ContactListFilters = {}) {
  const where = contactListWhere(filters);

  const sort = resolveSort(
    Object.keys(CONTACT_SORT_COLUMNS) as ContactSortKey[],
    { sort: filters.sort, dir: filters.dir },
    { key: "createdAt", dir: "desc" },
  );

  const order = filters.custom?.order ?? orderByColumn(CONTACT_SORT_COLUMNS[sort.key], sort.dir, contacts.id);
  const ranked = filters.group
    ? db
        .select({ id: contacts.id, rn: dsql<number>`row_number() over (partition by ${filters.group.key} order by ${order})`.as("rn") })
        .from(contacts)
        .leftJoin(companies, eq(companies.id, contacts.companyId))
        .where(where)
        .as("ranked")
    : null;
  const rowsWhere = ranked && filters.group
    ? and(where, inArray(contacts.id, db.select({ id: ranked.id }).from(ranked).where(lte(ranked.rn, filters.group.cap))))
    : where;

  const [rows, countRows] = await Promise.all([
    db
      .select({
        contact: contacts,
        companyName: companies.name,
        companyBrandKit: companies.brandKit,
        openDeals: contactOpenDealsSql,
        ownerId: contactOwnerSql,
        // Under a test record (their company's flag, or a lead of theirs): the
        // list shows them, badged; every number leaves them out.
        testRecord: dsql<boolean>`${isTestContact(contacts.id)}`,
        groupKey: dsql<string | null>`${filters.group?.key ?? dsql`null`}`,
      })
      .from(contacts)
      .leftJoin(companies, eq(companies.id, contacts.companyId))
      .where(rowsWhere)
      .orderBy(order)
      .limit(filters.limit ?? 50)
      .offset(filters.offset ?? 0),
    db
      .select({ count: dsql<number>`count(*)::int` })
      .from(contacts)
      .where(where),
  ]);

  return {
    // A row says its group only on the board, so list_contacts reads as it did.
    rows: rows.map(({ companyBrandKit, groupKey, ...row }) => ({
      ...row,
      ...(filters.group ? { groupKey } : {}),
      companyLogoUrl: companyLogo(companyBrandKit),
    })),
    total: countRows[0]?.count ?? 0,
  };
}

/** How many people each group holds under the list's filters: the board's column counts (Corwin). */
export async function contactGroupCounts(db: DbOrTx, filters: ContactListFilters, key: SQL) {
  return db
    .select({ key: dsql<string | null>`${key}`, n: dsql<number>`count(*)::int` })
    .from(contacts)
    .where(contactListWhere(filters))
    .groupBy(dsql`1`);
}

/** The same aggregates, one row per value of a board's `key` (`g`): the totals under its columns (Corwin). */
export async function contactGroupTotals(db: DbOrTx, filters: ContactListFilters, select: Record<string, SQL>, key: SQL) {
  return (await db.select({ g: dsql<string | null>`${key}`, ...select }).from(contacts).where(contactListWhere(filters)).groupBy(dsql`1`)) as Record<string, unknown>[];
}

/** One row of aggregates under the list's filters: the totals under its columns (Corwin); see `leadTotals`. */
export async function contactTotals(db: DbOrTx, filters: ContactListFilters, select: Record<string, SQL>) {
  const [row] = await db.select(select).from(contacts).where(contactListWhere(filters));
  return (row ?? {}) as Record<string, unknown>;
}

export async function getContactWithCompany(db: DbOrTx, id: string) {
  const rows = await db
    .select({ contact: contacts, company: companies })
    .from(contacts)
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(eq(contacts.id, id))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Every opportunity this person is on, newest first.
 *
 * Two ways to be on one: filed under it as its main contact, or attached to
 * someone else's as an extra name. Attached people were invisible here, so the
 * relationship only read one way — the deal page listed them, their own page
 * showed nothing. `role` says which of the two it is, because "your
 * opportunity" and "an opportunity you sit on" are not the same news.
 */
export async function dealsForContact(
  db: DbOrTx,
  contactId: string,
  /** No limit unless asked: the contact page shows every one. */
  page: { limit?: number; offset?: number } = {},
) {
  const attached = db
    .select({ dealId: dealContacts.dealId })
    .from(dealContacts)
    .where(eq(dealContacts.contactId, contactId));
  return db
    .select({
      ...getTableColumns(deals),
      role: dsql<"primary" | "attached">`CASE WHEN ${deals.contactId} = ${contactId} THEN 'primary' ELSE 'attached' END`,
    })
    .from(deals)
    .where(or(eq(deals.contactId, contactId), inArray(deals.id, attached)))
    .orderBy(desc(deals.createdAt), desc(deals.id))
    .limit(page.limit ?? Number.MAX_SAFE_INTEGER)
    .offset(page.offset ?? 0);
}
