import { and, desc, eq, gte, ilike, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { businessMonth } from "@/common/business-days";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, deals, leads, partnerPayouts, partners, pipelineStages, users } from "@/db/schema";
import { companyLogo } from "@/modules/brand-kit/logo";
import { monthRange } from "@codefox/shared/charts/geometry";
import { orderByColumn, resolveSort } from "@/lib/sort";
import { phoneMatches, phoneQuery } from "@/modules/search/phone";
import { isTestContact, isTestDeal, isTestLead, isTestPartner } from "@/modules/test-records/service";
import type { Partner } from "./service";
import type { CustomListQuery } from "@/modules/custom-fields/lists";
import { kindEarnsSql } from "@/modules/settings/option-lists";
import { commissionTerms, partnerSharesSql, type CommissionTerms } from "./commission";
import { contactNameLike } from "@/modules/search/name";

/** Whitelisted sortable columns for the partners list (server ORDER BY). */
const PARTNER_SORT_COLUMNS = {
  name: partners.name,
  company: companies.name,
  status: partners.status,
  commission: partners.commissionPct,
  location: partners.location,
  owner: users.name,
  createdAt: partners.createdAt,
  updatedAt: partners.updatedAt,
} as const;

type PartnerSortKey = keyof typeof PARTNER_SORT_COLUMNS;

export interface PartnerRow {
  partner: Partner;
  contactName: string;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  linkedinUrl: string | null;
  companyName: string | null;
  companyWebsite: string | null;
  ownerName: string | null;
  /** The partner's company logo, from its brand kit; the list and the page draw it. */
  companyLogoUrl: string | null;
  /** The partner's person: their saved photo, and whether they may be rung. */
  avatarUrl: string | null;
  doNotCall: boolean;
  /** A test partner (`isTestPartner`): listed with the badge, left out of the figures. */
  testRecord: boolean;
}

export interface ListPartnersFilters {
  status?: Partner["status"];
  /** referral / delivery / technology — what half the detail page gates on. */
  kind?: Partner["kind"];
  /** Whether a signed agreement is on file. */
  agreement?: boolean;
  ownerId?: string;
  region?: string;
  query?: string;
  /** Its own fields, from the address or list_partners' `fields` (`custom-fields/lists.ts`, K2). */
  custom?: CustomListQuery;
  sort?: string;
  dir?: string;
  limit?: number;
  /** Rows to skip — the list pages page with this rather than raising the cap. */
  offset?: number;
}

const SELECTION = {
  partner: partners,
  firstName: contacts.firstName,
  lastName: contacts.lastName,
  jobTitle: contacts.jobTitle,
  email: contacts.email,
  phone: contacts.phone,
  linkedinUrl: contacts.linkedinUrl,
  companyName: companies.name,
  companyWebsite: companies.website,
  ownerName: users.name,
  companyBrandKit: companies.brandKit,
  avatarUrl: contacts.avatarUrl,
  doNotCall: contacts.doNotCall,
  testRecord: sql<boolean>`${isTestPartner(partners.id)}`,
} as const;

function mapRow(r: {
  partner: Partner;
  firstName: string;
  lastName: string | null;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  linkedinUrl: string | null;
  companyName: string | null;
  companyWebsite: string | null;
  ownerName: string | null;
  companyBrandKit: unknown;
  avatarUrl: string | null;
  doNotCall: boolean;
  testRecord: boolean;
}): PartnerRow {
  return {
    partner: r.partner,
    contactName: `${r.firstName} ${r.lastName ?? ""}`.trim(),
    jobTitle: r.jobTitle,
    email: r.email,
    phone: r.phone,
    linkedinUrl: r.linkedinUrl,
    companyName: r.companyName,
    companyWebsite: r.companyWebsite,
    ownerName: r.ownerName,
    companyLogoUrl: companyLogo(r.companyBrandKit),
    avatarUrl: r.avatarUrl,
    doNotCall: r.doNotCall,
    testRecord: r.testRecord,
  };
}

/** The WHERE of the partners list, shared by the rows, the count and the status
 *  strip — which have to agree about what "the list" is or the strip describes
 *  a different set of partners than the one on screen. */
function partnerConditions(filters: ListPartnersFilters) {
  const conditions = [];
  if (filters.status) conditions.push(eq(partners.status, filters.status));
  if (filters.kind) conditions.push(eq(partners.kind, filters.kind));
  if (filters.agreement !== undefined) {
    conditions.push(eq(partners.agreementSigned, filters.agreement));
  }
  if (filters.ownerId) conditions.push(eq(partners.ownerId, filters.ownerId));
  if (filters.region) conditions.push(eq(partners.location, filters.region));
  conditions.push(...(filters.custom?.where ?? []));
  if (filters.query) {
    const q = `%${filters.query}%`;
    // The whole contact, not just their first name. The placeholder promises
    // "Search partner, contact, company…", and searching a partner's contact by
    // surname or email returned nothing at all — the page rendered its empty
    // state, so the partner read as deleted rather than as not-matched. The
    // same wrong row set was served by /api/partners/export?q=…, which made a
    // filtered CSV come back empty. `listPartnerLeads` has always searched all
    // four; this is that list.
    const digits = phoneQuery(filters.query);
    conditions.push(
      or(
        ilike(partners.name, q),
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

export async function listPartners(
  db: DbOrTx,
  filters: ListPartnersFilters = {},
): Promise<{ rows: PartnerRow[]; total: number }> {
  const conditions = partnerConditions(filters);
  const where = conditions.length ? and(...conditions) : undefined;

  const sort = resolveSort(
    Object.keys(PARTNER_SORT_COLUMNS) as PartnerSortKey[],
    { sort: filters.sort, dir: filters.dir },
    { key: "createdAt", dir: "desc" },
  );

  const rows = await db
    .select(SELECTION)
    .from(partners)
    .innerJoin(contacts, eq(contacts.id, partners.contactId))
    .leftJoin(companies, eq(companies.id, partners.companyId))
    .leftJoin(users, eq(users.id, partners.ownerId))
    .where(where)
    .orderBy(filters.custom?.order ?? orderByColumn(PARTNER_SORT_COLUMNS[sort.key], sort.dir, partners.id))
    .limit(filters.limit ?? 200)
    .offset(filters.offset ?? 0);

  const counted = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(partners)
    .innerJoin(contacts, eq(contacts.id, partners.contactId))
    .leftJoin(companies, eq(companies.id, partners.companyId))
    .where(where);

  return { total: counted[0]?.n ?? rows.length, rows: rows.map(mapRow) };
}

/**
 * How the list splits by status, under every filter EXCEPT status itself — so
 * the strip above the table reads as "of what you are looking at, this many are
 * active", and each figure is a live link to that bucket rather than a number
 * that contradicts the one the header prints. The strip counts the rows it
 * links to, test partners among them; `figures`, the header's partners and
 * active, leaves them out as every figure does (Bastian).
 */
export interface PartnerCounts {
  byStatus: Record<Partner["status"], number>;
  figures: { partners: number; active: number };
}

export async function partnerStatusCounts(
  db: DbOrTx,
  filters: Omit<ListPartnersFilters, "status"> = {},
): Promise<PartnerCounts> {
  const conditions = partnerConditions({ ...filters, status: undefined });
  const rows = await db
    .select({
      status: partners.status,
      n: sql<number>`count(*)::int`,
      real: sql<number>`(count(*) FILTER (WHERE NOT ${isTestPartner(partners.id)}))::int`,
    })
    .from(partners)
    .innerJoin(contacts, eq(contacts.id, partners.contactId))
    .leftJoin(companies, eq(companies.id, partners.companyId))
    .where(conditions.length ? and(...conditions) : undefined)
    .groupBy(partners.status);
  const byStatus: Record<Partner["status"], number> = { pending: 0, active: 0, ended: 0 };
  const figures = { partners: 0, active: 0 };
  for (const r of rows) {
    byStatus[r.status] = r.n;
    figures.partners += r.real;
    if (r.status === "active") figures.active = r.real;
  }
  return { byStatus, figures };
}

/**
 * Partners per region under the current filters, region itself excluded —
 * otherwise the breakdown of a list filtered to "UK" is one bar reading 100%.
 * Partners with no region are left out rather than drawn as a blank row.
 */
export async function partnerRegionCounts(
  db: DbOrTx,
  filters: Omit<ListPartnersFilters, "region"> = {},
): Promise<{ region: string; count: number }[]> {
  const conditions = partnerConditions({ ...filters, region: undefined });
  conditions.push(sql`coalesce(${partners.location}, '') <> ''`);
  const rows = await db
    .select({ region: partners.location, n: sql<number>`count(*)::int` })
    .from(partners)
    .innerJoin(contacts, eq(contacts.id, partners.contactId))
    .leftJoin(companies, eq(companies.id, partners.companyId))
    .where(and(...conditions))
    .groupBy(partners.location);
  return rows.map((r) => ({ region: r.region ?? "", count: r.n }));
}

export async function getPartnerDetail(db: DbOrTx, id: string): Promise<PartnerRow | null> {
  const rows = await db
    .select(SELECTION)
    .from(partners)
    .innerJoin(contacts, eq(contacts.id, partners.contactId))
    .leftJoin(companies, eq(companies.id, partners.companyId))
    .leftJoin(users, eq(users.id, partners.ownerId))
    .where(eq(partners.id, id))
    .limit(1);
  const r = rows[0];
  return r ? mapRow(r) : null;
}

/**
 * The partner id for this contact under a brand, or null. One person keeps one
 * Partner per brand — the CSV import calls this to skip re-creating a duplicate
 * Partner when the same list is imported twice (the contact itself is already
 * deduped by mobile/email in `createOrMergeContact`).
 */
export async function findPartnerByContact(
  db: DbOrTx,
  contactId: string,
  brandId: string,
): Promise<string | null> {
  const rows = await db
    .select({ id: partners.id })
    .from(partners)
    .where(and(eq(partners.contactId, contactId), eq(partners.brandId, brandId)))
    .limit(1);
  return rows[0]?.id ?? null;
}

/**
 * Partners a human may newly attribute as an introducer — `active`/`pending`
 * only (PRD §7). Optionally excludes the partner whose *own* contact or company
 * is the record being attributed, so the picker never offers a partner as the
 * introducer of their own contact/company (PRD §6.2 trap, AC #3).
 */
export async function listAttributablePartners(
  db: DbOrTx,
  opts: { forContactId?: string; forCompanyId?: string } = {},
): Promise<{ id: string; name: string; status: Partner["status"] }[]> {
  const conditions = [
    inArray(partners.status, ["active", "pending"] as const),
    // Only a partner whose kind earns introduces business (Bastian #4; the kind's role since migration 0175).
    kindEarnsSql(partners.kind),
  ];
  if (opts.forContactId) conditions.push(ne(partners.contactId, opts.forContactId));
  if (opts.forCompanyId) {
    // company_id is nullable — `<> x` would drop null rows, so keep those.
    conditions.push(or(isNull(partners.companyId), ne(partners.companyId, opts.forCompanyId))!);
  }
  return db
    .select({ id: partners.id, name: partners.name, status: partners.status })
    .from(partners)
    .where(and(...conditions))
    .orderBy(partners.name);
}

/**
 * Everything a detail-page attribution picker needs: the partners it may offer
 * (active/pending, never the record's own partner), plus the currently-attributed
 * partner resolved to a name — even if that partner is now `ended` (so an existing
 * attribution still displays). Keeps each page's wiring to one call.
 */
export async function getAttributionOptions(
  db: DbOrTx,
  opts: { partnerId: string | null; forContactId?: string; forCompanyId?: string },
): Promise<{
  current: { id: string; name: string } | null;
  options: { id: string; name: string }[] }> {
  const options = await listAttributablePartners(db, {
    forContactId: opts.forContactId,
    forCompanyId: opts.forCompanyId,
  });
  let current: { id: string; name: string } | null = null;
  if (opts.partnerId) {
    current =
      (
        await db
          .select({ id: partners.id, name: partners.name })
          .from(partners)
          .where(eq(partners.id, opts.partnerId))
          .limit(1)
      )[0] ?? null;
  }
  return { current, options: options.map((o) => ({ id: o.id, name: o.name })) };
}

interface PartnerIntroductions {
  leads: { id: string; name: string; status: string }[];
  contacts: { id: string; name: string }[];
  companies: { id: string; name: string }[];
  deals: { id: string; title: string; status: string; valueCentimes: bigint | null; currency: string }[];
}

/**
 * The records a partner introduced, grouped by kind. The partner's *own* contact
 * and *own* company are excluded — those are the partner's identity (whom they
 * are), not whom they introduced (PRD §6.2 trap, AC #3). Newest first, capped.
 */
export async function getPartnerIntroductions(
  db: DbOrTx,
  partnerId: string,
): Promise<PartnerIntroductions> {
  const self = (
    await db
      .select({ contactId: partners.contactId, companyId: partners.companyId })
      .from(partners)
      .where(eq(partners.id, partnerId))
      .limit(1)
  )[0];
  const ownContactId = self?.contactId ?? "";
  const ownCompanyId = self?.companyId ?? null;

  const [introContacts, introCompanies, introLeads, introDeals] = await Promise.all([
    db
      .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName })
      .from(contacts)
      .where(and(eq(contacts.partnerId, partnerId), ne(contacts.id, ownContactId)))
      .orderBy(desc(contacts.createdAt))
      .limit(200),
    db
      .select({ id: companies.id, name: companies.name })
      .from(companies)
      .where(
        ownCompanyId
          ? and(eq(companies.partnerId, partnerId), ne(companies.id, ownCompanyId))
          : eq(companies.partnerId, partnerId),
      )
      .orderBy(desc(companies.createdAt))
      .limit(200),
    db
      .select({
        id: leads.id,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        status: leads.status,
      })
      .from(leads)
      .innerJoin(contacts, eq(contacts.id, leads.contactId))
      .where(eq(leads.partnerId, partnerId))
      .orderBy(desc(leads.createdAt))
      .limit(200),
    db
      .select({
        id: deals.id,
        title: deals.title,
        status: deals.status,
        valueCentimes: deals.valueCentimes,
        currency: deals.currency,
      })
      .from(deals)
      .where(eq(deals.partnerId, partnerId))
      .orderBy(desc(deals.createdAt))
      .limit(200),
  ]);

  return {
    contacts: introContacts.map((c) => ({
      id: c.id,
      name: `${c.firstName} ${c.lastName ?? ""}`.trim(),
    })),
    companies: introCompanies,
    leads: introLeads.map((l) => ({
      id: l.id,
      name: `${l.firstName} ${l.lastName ?? ""}`.trim(),
      status: l.status,
    })),
    deals: introDeals,
  };
}

/** A partner's net paid in one currency (minor units; can be negative between a
 *  clawback and the next payment). Currencies are never summed together. */
export interface CurrencyNet {
  currency: string;
  netCentimes: bigint;
}

/** A currency's net plus what it is made of — the tile over the ledger says
 *  "4 entries since 12 Mar 2026" rather than a figure with no provenance. */
interface PartnerCurrencyNet extends CurrencyNet {
  entries: number;
  /** The oldest payout in this currency, "YYYY-MM-DD". */
  firstPaidOn: string | null;
}

/**
 * The narrowing the payout ledger's own filter bar applies, so the figures
 * above the rows can be the figures of those rows. The tiles and the by-month
 * chart used to be lifetime totals sitting inside the same card as a filtered
 * table, which reads as its sum.
 */
interface PayoutFilters {
  dealId?: string;
  /** "YYYY-MM-DD", inclusive. */
  from?: string;
  to?: string;
}

/**
 * A payout on a test record is no payout in a partner's figures (Bastian's PRD
 * section 5 rule 7): net paid, the ledger, the chart and the list's
 * column leave it out, as the partner's own portal does. A read narrowed to one
 * deal is that deal's own ledger and keeps it, marked `testRecord`, so a test
 * deal's page still shows what was paid on it.
 */
function countedPayouts(dealId?: string) {
  return dealId ? undefined : sql`NOT ${isTestDeal(partnerPayouts.dealId)}`;
}

/** net_paid = SUM(amount_centimes) per currency for one partner (PRD §9),
 *  payouts on a test record left out. */
export async function getPartnerNetPaid(
  db: DbOrTx,
  partnerId: string,
  filters: PayoutFilters = {},
): Promise<PartnerCurrencyNet[]> {
  const conditions = [eq(partnerPayouts.partnerId, partnerId), countedPayouts(filters.dealId)];
  if (filters.dealId) conditions.push(eq(partnerPayouts.dealId, filters.dealId));
  if (filters.from) conditions.push(gte(partnerPayouts.paidOn, filters.from));
  if (filters.to) conditions.push(lte(partnerPayouts.paidOn, filters.to));
  const rows = await db
    .select({
      currency: partnerPayouts.currency,
      net: sql<string>`sum(${partnerPayouts.amountCentimes})::text`,
      entries: sql<number>`count(*)::int`,
      firstPaidOn: sql<string | null>`min(${partnerPayouts.paidOn})::text`,
    })
    .from(partnerPayouts)
    .where(and(...conditions))
    .groupBy(partnerPayouts.currency)
    .orderBy(partnerPayouts.currency);
  return rows.map((r) => ({
    currency: r.currency,
    netCentimes: BigInt(r.net ?? "0"),
    entries: r.entries,
    firstPaidOn: r.firstPaidOn,
  }));
}

/** The deals this partner has actually been paid on — the options of the
 *  ledger's deal filter, so it can never offer a deal with nothing to show. */
export async function partnerPayoutDeals(
  db: DbOrTx,
  partnerId: string,
): Promise<{ id: string; title: string }[]> {
  return db
    .selectDistinct({ id: deals.id, title: deals.title })
    .from(partnerPayouts)
    .innerJoin(deals, eq(deals.id, partnerPayouts.dealId))
    .where(and(eq(partnerPayouts.partnerId, partnerId), countedPayouts()))
    .orderBy(deals.title);
}

/**
 * net_paid per (partner, currency), for the partners list column.
 *
 * Scoped to the ids just fetched. It used to group the whole payout table and
 * hand back every partner that has ever been paid, on every render of a page
 * that shows a hundred of them — the map grew with the ledger rather than with
 * the screen.
 */
export async function netPaidByPartner(
  db: DbOrTx,
  ids: string[],
): Promise<Map<string, CurrencyNet[]>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      partnerId: partnerPayouts.partnerId,
      currency: partnerPayouts.currency,
      net: sql<string>`sum(${partnerPayouts.amountCentimes})::text`,
    })
    .from(partnerPayouts)
    .where(and(inArray(partnerPayouts.partnerId, ids), countedPayouts()))
    .groupBy(partnerPayouts.partnerId, partnerPayouts.currency);
  const map = new Map<string, CurrencyNet[]>();
  for (const r of rows) {
    const list = map.get(r.partnerId) ?? [];
    list.push({ currency: r.currency, netCentimes: BigInt(r.net ?? "0") });
    map.set(r.partnerId, list);
  }
  return map;
}

interface PayoutRow {
  id: string;
  partnerId: string;
  partnerName: string;
  dealId: string;
  dealTitle: string;
  amountCentimes: bigint;
  currency: string;
  paidOn: string;
  reference: string | null;
  notes: string | null;
  createdByName: string | null;
  createdAt: Date;
  /** Paid on a test record: listed only when the read names its deal. */
  testRecord: boolean;
}

/** Payout entries newest first, filterable by partner, deal and date range, and
 *  paged — a deal accumulates payouts indefinitely (PRD §9). A payout on a test
 *  record is left out unless `dealId` names its deal (see `countedPayouts`). */
export async function listPartnerPayouts(
  db: DbOrTx,
  filters: {
    partnerId?: string;
    dealId?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<{ rows: PayoutRow[]; total: number }> {
  const conditions = [countedPayouts(filters.dealId)];
  if (filters.partnerId) conditions.push(eq(partnerPayouts.partnerId, filters.partnerId));
  if (filters.dealId) conditions.push(eq(partnerPayouts.dealId, filters.dealId));
  if (filters.from) conditions.push(gte(partnerPayouts.paidOn, filters.from));
  if (filters.to) conditions.push(lte(partnerPayouts.paidOn, filters.to));
  const where = and(...conditions);

  const rows = await db
    .select({
      id: partnerPayouts.id,
      partnerId: partnerPayouts.partnerId,
      partnerName: partners.name,
      dealId: partnerPayouts.dealId,
      dealTitle: deals.title,
      amountCentimes: partnerPayouts.amountCentimes,
      currency: partnerPayouts.currency,
      paidOn: partnerPayouts.paidOn,
      reference: partnerPayouts.reference,
      notes: partnerPayouts.notes,
      createdByName: users.name,
      createdAt: partnerPayouts.createdAt,
      testRecord: sql<boolean>`${isTestDeal(partnerPayouts.dealId)}`,
    })
    .from(partnerPayouts)
    .innerJoin(partners, eq(partners.id, partnerPayouts.partnerId))
    .innerJoin(deals, eq(deals.id, partnerPayouts.dealId))
    .leftJoin(users, eq(users.id, partnerPayouts.createdBy))
    .where(where)
    .orderBy(desc(partnerPayouts.paidOn), desc(partnerPayouts.createdAt), desc(partnerPayouts.id))
    .limit(filters.limit ?? 50)
    .offset(filters.offset ?? 0);

  const counted = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(partnerPayouts)
    .where(where);

  return { total: counted[0]?.n ?? rows.length, rows };
}

interface PayoutMonth {
  currency: string;
  /** "YYYY-MM". */
  month: string;
  /** What was paid that month, and what was taken back — both positive. */
  paidCentimes: bigint;
  clawbackCentimes: bigint;
}

/**
 * A partner's payouts by month and currency, for the chart above the ledger.
 *
 * Grouped in the database rather than folded up from the rows on screen: the
 * ledger shows one page of fifty, so a chart built from those would be the
 * shape of a page rather than the shape of the year.
 */
/**
 * The date the by-month chart reads from: the later of its own rolling window
 * and the caller's date filter.
 *
 * Taking the window's start unconditionally would widen a narrower filter back
 * out, and the chart would draw months the ledger under it has just excluded.
 * Both are "YYYY-MM-DD", which compares correctly as text.
 */
export function payoutMonthsFloor(windowStart: string, from?: string): string {
  return from && from > windowStart ? from : windowStart;
}

/**
 * The months a payout chart draws, as "YYYY-MM", oldest first.
 *
 * The same window `partnerPayoutMonths` queries — the later of the rolling
 * floor and the reader's `from`, up to their `to` — because the axis and the
 * data have to agree. Drawing a fixed trailing year under a two-month filter
 * put ten empty columns beside the two with anything in them and read as a
 * partner who had stopped being paid.
 *
 * An impossible window (`to` before the floor) is no months rather than a
 * negative range, so the caller draws its empty state.
 *
 * The months are the business calendar's, as `paid_on` is a date somebody
 * typed on it: on the UTC clock a payout dated the 1st was off the axis until
 * 04:00 in Dubai.
 */
export function payoutMonthKeys(
  months: number,
  filters: PayoutFilters = {},
  now = new Date(),
): string[] {
  const first = payoutMonthsFloor(`${businessMonth(now, -(months - 1))}-01`, filters.from).slice(0, 7);
  const thisMonth = businessMonth(now);
  // A `to` in the future does not extend the axis past the months that exist.
  const last = filters.to && filters.to.slice(0, 7) < thisMonth ? filters.to.slice(0, 7) : thisMonth;
  return monthRange(first, last);
}

export async function partnerPayoutMonths(
  db: DbOrTx,
  partnerId: string,
  months = 12,
  filters: PayoutFilters = {},
): Promise<PayoutMonth[]> {
  // The window is computed here rather than in SQL: `paid_on` is a date column
  // and every other filter on it already compares against a "YYYY-MM-DD".
  const from = payoutMonthsFloor(`${businessMonth(new Date(), -(months - 1))}-01`, filters.from);
  const conditions = [eq(partnerPayouts.partnerId, partnerId), gte(partnerPayouts.paidOn, from), countedPayouts(filters.dealId)];
  if (filters.dealId) conditions.push(eq(partnerPayouts.dealId, filters.dealId));
  if (filters.to) conditions.push(lte(partnerPayouts.paidOn, filters.to));
  const month = sql<string>`to_char(${partnerPayouts.paidOn}, 'YYYY-MM')`;
  const rows = await db
    .select({
      currency: partnerPayouts.currency,
      month,
      // A clawback is a negative row, never a deletion, so the two directions
      // are split here and drawn as two bars — netting them would hide a month
      // that paid 10 000 and took 9 800 back.
      paid: sql<string>`sum(case when ${partnerPayouts.amountCentimes} > 0 then ${partnerPayouts.amountCentimes} else 0 end)::text`,
      clawback: sql<string>`sum(case when ${partnerPayouts.amountCentimes} < 0 then -${partnerPayouts.amountCentimes} else 0 end)::text`,
    })
    .from(partnerPayouts)
    .where(and(...conditions))
    .groupBy(partnerPayouts.currency, month)
    .orderBy(month);
  return rows.map((r) => ({
    currency: r.currency,
    month: r.month,
    paidCentimes: BigInt(r.paid ?? "0"),
    clawbackCentimes: BigInt(r.clawback ?? "0"),
  }));
}

export type IntroKind = "deals" | "leads" | "contacts" | "companies";

interface IntroRow {
  id: string;
  label: string;
  status?: string;
  valueCentimes?: bigint | null;
  currency?: string;
  /** An opportunity's stage, and the partner's share once it is agreed on it. */
  stageName?: string | null;
  partnerPct?: string | null;
  shareAgreed?: boolean;
}

/**
 * One kind of introduced record, one page at a time.
 *
 * {@link getPartnerIntroductions} fetches all four kinds at 200 rows each on
 * every load and has no page two; the detail page reads one tab at a time, so
 * it asks for one. The partner's own contact and company are still excluded —
 * they are who the partner is, not whom they introduced (PRD §6.2 trap) — but
 * the ids come from the caller, which already holds the partner row, rather
 * than from a second lookup.
 */
export async function listPartnerIntroductions(
  db: DbOrTx,
  opts: {
    partnerId: string;
    kind: IntroKind;
    ownContactId: string;
    ownCompanyId: string | null;
    limit: number;
    offset: number;
  },
): Promise<IntroRow[]> {
  const { partnerId, ownContactId, ownCompanyId, limit, offset } = opts;
  const name = (first: string, last: string | null) => `${first} ${last ?? ""}`.trim();

  switch (opts.kind) {
    case "deals": {
      const rows = await db
        .select({
          id: deals.id,
          title: deals.title,
          status: deals.status,
          valueCentimes: deals.valueCentimes,
          currency: deals.currency,
          stageName: pipelineStages.name,
          partnerPct: deals.partnerPct,
          confirmedAt: deals.partnerPctConfirmedAt,
        })
        .from(deals)
        .leftJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
        // A test record is no introduction: the tab's count leaves it out, so the list does (audit).
        .where(and(eq(deals.partnerId, partnerId), sql`NOT ${isTestDeal(deals.id)}`))
        // `id` last so the page order is total: two rows written in one
        // transaction share a `created_at`, and OFFSET over a partial order
        // can serve one of them twice and the other never.
        .orderBy(desc(deals.createdAt), desc(deals.id))
        .limit(limit)
        .offset(offset);
      return rows.map((d) => ({
        id: d.id,
        label: d.title,
        status: d.status,
        valueCentimes: d.valueCentimes,
        currency: d.currency,
        stageName: d.stageName,
        partnerPct: d.partnerPct,
        shareAgreed: d.confirmedAt !== null,
      }));
    }
    case "leads": {
      const rows = await db
        .select({
          id: leads.id,
          firstName: contacts.firstName,
          lastName: contacts.lastName,
          status: leads.status,
        })
        .from(leads)
        .innerJoin(contacts, eq(contacts.id, leads.contactId))
        .where(and(eq(leads.partnerId, partnerId), sql`NOT ${isTestLead(leads.id)}`))
        // `id` last so the page order is total: two rows written in one
        // transaction share a `created_at`, and OFFSET over a partial order
        // can serve one of them twice and the other never.
        .orderBy(desc(leads.createdAt), desc(leads.id))
        .limit(limit)
        .offset(offset);
      return rows.map((l) => ({ id: l.id, label: name(l.firstName, l.lastName), status: l.status }));
    }
    case "contacts": {
      const rows = await db
        .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName })
        .from(contacts)
        .where(and(eq(contacts.partnerId, partnerId), ne(contacts.id, ownContactId), sql`NOT ${isTestContact(contacts.id)}`))
        // `id` last so the page order is total: two rows written in one
        // transaction share a `created_at`, and OFFSET over a partial order
        // can serve one of them twice and the other never.
        .orderBy(desc(contacts.createdAt), desc(contacts.id))
        .limit(limit)
        .offset(offset);
      return rows.map((c) => ({ id: c.id, label: name(c.firstName, c.lastName) }));
    }
    case "companies": {
      const rows = await db
        .select({ id: companies.id, name: companies.name })
        .from(companies)
        .where(and(eq(companies.partnerId, partnerId), ownCompanyId ? ne(companies.id, ownCompanyId) : undefined, eq(companies.isTest, false)))
        // `id` last so the page order is total: two rows written in one
        // transaction share a `created_at`, and OFFSET over a partial order
        // can serve one of them twice and the other never.
        .orderBy(desc(companies.createdAt), desc(companies.id))
        .limit(limit)
        .offset(offset);
      return rows.map((c) => ({ id: c.id, label: c.name }));
    }
  }
}

/** One currency's total and how many opportunities make it up. */
export interface CurrencyTotal {
  currency: string;
  totalCentimes: bigint;
  count: number;
}

/**
 * A partner's business in figures: the leads and opportunities they introduced,
 * the open pipeline and the won value from them, and how many of those
 * opportunities still wait for an agreed share (their part of the "Referrals
 * to agree" queue on Opportunities; a lost one waits for nothing).
 *
 * Money is per currency, largest first, never summed across currencies. A test
 * record is no introduction (Bastian's PRD, section 5 rule 7), as in
 * {@link getPartnerSummary}.
 */
interface PartnerFigures {
  leads: number;
  deals: number;
  open: CurrencyTotal[];
  won: CurrencyTotal[];
  openCount: number;
  wonCount: number;
  lostCount: number;
  toAgree: number;
}

const noFigures = (): PartnerFigures => ({
  leads: 0,
  deals: 0,
  open: [],
  won: [],
  openCount: 0,
  wonCount: 0,
  lostCount: 0,
  toAgree: 0,
});

/** {@link PartnerFigures} for each of these partners (a list's page, or one partner). */
export async function partnerFigures(db: DbOrTx, ids: string[]): Promise<Map<string, PartnerFigures>> {
  const map = new Map(ids.map((id) => [id, noFigures()]));
  if (ids.length === 0) return map;
  const [leadRows, dealRows] = await Promise.all([
    db
      .select({ partnerId: leads.partnerId, n: sql<number>`count(*)::int` })
      .from(leads)
      .where(and(inArray(leads.partnerId, ids), sql`NOT ${isTestLead(leads.id)}`))
      .groupBy(leads.partnerId),
    db
      .select({
        partnerId: deals.partnerId,
        status: deals.status,
        currency: deals.currency,
        n: sql<number>`count(*)::int`,
        total: sql<string | null>`sum(${deals.valueCentimes})::text`,
        // A partner paid a fixed amount per won deal has no share to agree (PART-12).
        toAgree: sql<number>`(count(*) filter (where ${deals.partnerPctConfirmedAt} is null and ${deals.status} <> 'lost' and ${partnerSharesSql(deals.partnerId)}))::int`,
      })
      .from(deals)
      .where(and(inArray(deals.partnerId, ids), sql`NOT ${isTestDeal(deals.id)}`))
      .groupBy(deals.partnerId, deals.status, deals.currency),
  ]);
  for (const r of leadRows) map.get(r.partnerId!)!.leads = r.n;
  for (const r of dealRows) {
    const f = map.get(r.partnerId!)!;
    f.deals += r.n;
    f.toAgree += r.toAgree;
    if (r.status === "lost") f.lostCount += r.n;
    if (r.status !== "open" && r.status !== "won") continue;
    if (r.status === "open") f.openCount += r.n;
    else f.wonCount += r.n;
    const total = BigInt(r.total ?? "0");
    if (total !== 0n) (r.status === "open" ? f.open : f.won).push({ currency: r.currency, totalCentimes: total, count: r.n });
  }
  const largestFirst = (a: CurrencyTotal, b: CurrencyTotal) =>
    a.totalCentimes < b.totalCentimes ? 1 : a.totalCentimes > b.totalCentimes ? -1 : 0;
  for (const f of map.values()) {
    f.open.sort(largestFirst);
    f.won.sort(largestFirst);
  }
  return map;
}

interface PartnerSummary {
  /** How the partner is paid: a share agreed deal by deal, or a fixed amount per won deal (PART-12). */
  commission: CommissionTerms;
  netPaidByCurrency: PartnerCurrencyNet[];
  introduced: { leads: number; contacts: number; companies: number; deals: number };
  confirmedRates: { dealId: string; dealTitle: string; partnerPct: string }[];
  /** Open pipeline and won value by currency, and the referrals still to agree. */
  figures: PartnerFigures;
}

/** A partner's headline numbers: net paid by currency, how many records they
 *  introduced, and their confirmed per-deal rates (PRD §10, `get_partner_summary`).
 *  A test record is no introduction (Bastian's PRD, section 5 rule 7),
 *  and a payout on one is no payout: net paid leaves it out, as the portal does. */
export async function getPartnerSummary(db: DbOrTx, partnerId: string): Promise<PartnerSummary> {
  const self = (
    await db
      .select({
        contactId: partners.contactId,
        companyId: partners.companyId,
        commissionKind: partners.commissionKind,
        commissionPct: partners.commissionPct,
        commissionFixedCentimes: partners.commissionFixedCentimes,
        commissionFixedCurrency: partners.commissionFixedCurrency,
      })
      .from(partners)
      .where(eq(partners.id, partnerId))
      .limit(1)
  )[0];
  const ownContactId = self?.contactId ?? "";
  const ownCompanyId = self?.companyId ?? null;
  const one = (rows: { n: number }[]) => rows[0]?.n ?? 0;

  const [netPaidByCurrency, leadsN, contactsN, companiesN, dealsN, confirmedRates, figures] =
    await Promise.all([
      getPartnerNetPaid(db, partnerId),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(leads)
        .where(and(eq(leads.partnerId, partnerId), sql`NOT ${isTestLead(leads.id)}`)),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(contacts)
        .where(
          and(eq(contacts.partnerId, partnerId), ne(contacts.id, ownContactId), sql`NOT ${isTestContact(contacts.id)}`),
        ),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(companies)
        .where(
          and(
            eq(companies.partnerId, partnerId),
            ownCompanyId ? ne(companies.id, ownCompanyId) : undefined,
            eq(companies.isTest, false),
          ),
        ),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(deals)
        .where(and(eq(deals.partnerId, partnerId), sql`NOT ${isTestDeal(deals.id)}`)),
      db
        .select({ dealId: deals.id, dealTitle: deals.title, partnerPct: deals.partnerPct })
        .from(deals)
        .where(and(eq(deals.partnerId, partnerId), sql`${deals.partnerPctConfirmedAt} IS NOT NULL`, sql`NOT ${isTestDeal(deals.id)}`))
        .orderBy(desc(deals.createdAt))
        .limit(200),
      partnerFigures(db, [partnerId]),
    ]);

  return {
    commission: commissionTerms(self ?? { commissionKind: "share", commissionPct: null, commissionFixedCentimes: null, commissionFixedCurrency: null }),
    figures: figures.get(partnerId)!,
    netPaidByCurrency,
    introduced: {
      leads: one(leadsN),
      contacts: one(contactsN),
      companies: one(companiesN),
      deals: one(dealsN),
    },
    confirmedRates,
  };
}

/** Whether a deal has any payout entries — gates the "changing a confirmed % on
 *  a deal with payouts needs an extra confirmation" rule (PRD §8, AC #15). */
export async function dealHasPayouts(db: DbOrTx, dealId: string): Promise<boolean> {
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(partnerPayouts)
    .where(eq(partnerPayouts.dealId, dealId));
  return (rows[0]?.n ?? 0) > 0;
}

/**
 * Whether a deal still has money outstanding with its partner, per currency.
 *
 * Distinct from {@link dealHasPayouts}, and the difference is the whole point.
 * A clawback is a **negative row**, not a deletion — `recordPartnerPayout` only
 * ever inserts, and nothing in this app deletes a `partner_payouts` row — so
 * `count(*) > 0` stays true forever once a single payment has been made, no
 * matter how completely it has been returned.
 *
 * That matters wherever refusing on "has payouts" would be permanent. The
 * attribution guard refuses to re-point a paid deal and tells the operator to
 * claw the payment back first; against a row count that instruction can never
 * be satisfied, and the deal is stuck crediting the wrong partner with no way
 * out short of hand-written SQL. Against the net it is exactly right: once
 * every currency nets to zero, nobody is holding money for this deal and
 * re-pointing it misattributes nothing.
 */
export async function dealHasOutstandingPayouts(db: DbOrTx, dealId: string): Promise<boolean> {
  const rows = await db
    .select({ net: sql<string>`sum(${partnerPayouts.amountCentimes})::text` })
    .from(partnerPayouts)
    .where(eq(partnerPayouts.dealId, dealId))
    .groupBy(partnerPayouts.currency);
  // Per currency, never across: a +500 USD and a -500 AED do not cancel.
  return rows.some((r) => BigInt(r.net ?? "0") !== 0n);
}

/**
 * Net paid on a single deal (payouts minus clawbacks), **per currency**.
 *
 * This used to sum every row and return one `bigint`, on the stated reasoning
 * that "all of a deal's payouts share the deal's currency". Each row does copy
 * the deal's currency when it is recorded — but the deal's currency was freely
 * editable afterwards, so a deal could hold payouts in two currencies and this
 * added them together. The deal page then labelled that sum with whatever
 * currency the deal happened to carry *now*: 500.00 USD plus 1 000.00 AED
 * rendered as "1 500 AED", a number that was never paid to anyone, directly
 * above the rows that each printed their own currency correctly.
 *
 * `updateDeal` now refuses to move the currency once payouts exist, so the
 * mixed shape cannot be created any more. This returns the same shape as
 * `getPartnerNetPaid` regardless: an existing mixed deal must still render
 * honestly, and a total that structurally cannot mix currencies is one fewer
 * assumption for the next reader to re-derive.
 */
export async function getDealNetPaid(db: DbOrTx, dealId: string): Promise<CurrencyNet[]> {
  const rows = await db
    .select({
      currency: partnerPayouts.currency,
      net: sql<string>`sum(${partnerPayouts.amountCentimes})::text`,
    })
    .from(partnerPayouts)
    .where(eq(partnerPayouts.dealId, dealId))
    .groupBy(partnerPayouts.currency)
    .orderBy(partnerPayouts.currency);
  return rows.map((r) => ({ currency: r.currency, netCentimes: BigInt(r.net ?? "0") }));
}
