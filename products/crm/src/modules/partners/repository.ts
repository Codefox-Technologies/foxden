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
  companyLogoUrl: string | null;
  /** The partner's person: their saved photo, and whether they may be rung. */
  avatarUrl: string | null;
  doNotCall: boolean;
  /** Listed with the badge, left out of the figures. */
  testRecord: boolean;
}

export interface ListPartnersFilters {
  status?: Partner["status"];
  kind?: Partner["kind"];
  agreement?: boolean;
  ownerId?: string;
  region?: string;
  query?: string;
  /** Its own fields, from the address or list_partners' `fields`. */
  custom?: CustomListQuery;
  sort?: string;
  dir?: string;
  limit?: number;
  /** The list pages page with this rather than raising the cap. */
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

/** Shared by the rows, the count and the status strip, which must agree about what the list is. */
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
    // The whole contact, not just their first name: the box promises "Search partner, contact, company…".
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
 * Counted under every filter except status. The strip counts the rows it links to, test partners among
 * them; `figures` leaves them out.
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

/** Every filter but the region itself, or a list filtered to one region is one bar at 100%. */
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

/** One person keeps one Partner per brand; the CSV import asks this before making one. */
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
 * `active` or `pending` only. Excludes the partner whose own contact or company is the record, so nobody
 * is offered as their own introducer.
 */
export async function listAttributablePartners(
  db: DbOrTx,
  opts: { forContactId?: string; forCompanyId?: string } = {},
): Promise<{ id: string; name: string; status: Partner["status"] }[]> {
  const conditions = [
    inArray(partners.status, ["active", "pending"] as const),
    // Only a partner whose kind earns introduces business.
    kindEarnsSql(partners.kind),
  ];
  if (opts.forContactId) conditions.push(ne(partners.contactId, opts.forContactId));
  if (opts.forCompanyId) {
    // company_id is nullable, and `<> x` would drop null rows.
    conditions.push(or(isNull(partners.companyId), ne(partners.companyId, opts.forCompanyId))!);
  }
  return db
    .select({ id: partners.id, name: partners.name, status: partners.status })
    .from(partners)
    .where(and(...conditions))
    .orderBy(partners.name);
}

/**
 * Also resolves the currently attributed partner to a name, even one now `ended`, so an existing
 * attribution still displays.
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
 * The partner's own contact and company are left out: they are who the partner is, not whom they
 * introduced. Newest first, capped.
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

/**
 * Minor units; can be negative between a clawback and the next payment. Currencies are never summed
 * together.
 */
export interface CurrencyNet {
  currency: string;
  netCentimes: bigint;
}

interface PartnerCurrencyNet extends CurrencyNet {
  entries: number;
  /** The oldest payout in this currency, "YYYY-MM-DD". */
  firstPaidOn: string | null;
}

/** The same narrowing for the rows and the figures above them, so the figures are those rows' sum. */
interface PayoutFilters {
  dealId?: string;
  /** "YYYY-MM-DD", inclusive. */
  from?: string;
  to?: string;
}

/**
 * A payout on a test record is left out of a partner's figures, as the portal does. A read narrowed to one
 * deal is that deal's own ledger and keeps it, marked `testRecord`.
 */
function countedPayouts(dealId?: string) {
  return dealId ? undefined : sql`NOT ${isTestDeal(partnerPayouts.dealId)}`;
}

/** Per currency, payouts on a test record left out. */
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

/** Scoped to the ids just fetched, or it would group the whole payout table on every render. */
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
  /** Listed only when the read names its deal. */
  testRecord: boolean;
}

/**
 * Newest first. A payout on a test record is left out unless `dealId` names its deal (see
 * `countedPayouts`).
 */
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
  /** Paid that month and taken back, both positive. */
  paidCentimes: bigint;
  clawbackCentimes: bigint;
}

/**
 * Grouped in the database: the ledger shows one page, so a chart built from its rows would be the shape of
 * a page.
 */
/**
 * The later of the chart's rolling window and the caller's filter, or the chart would draw months the
 * ledger under it has excluded.
 */
function payoutMonthsFloor(windowStart: string, from?: string): string {
  return from && from > windowStart ? from : windowStart;
}

/**
 * "YYYY-MM", oldest first, over the same window `partnerPayoutMonths` queries, so the axis and the data
 * agree. An impossible window is no months. The months are the business calendar's, as `paid_on` is a date
 * typed on it.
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
  // Computed here, not in SQL: `paid_on` is a date column compared against "YYYY-MM-DD".
  const from = payoutMonthsFloor(`${businessMonth(new Date(), -(months - 1))}-01`, filters.from);
  const conditions = [eq(partnerPayouts.partnerId, partnerId), gte(partnerPayouts.paidOn, from), countedPayouts(filters.dealId)];
  if (filters.dealId) conditions.push(eq(partnerPayouts.dealId, filters.dealId));
  if (filters.to) conditions.push(lte(partnerPayouts.paidOn, filters.to));
  const month = sql<string>`to_char(${partnerPayouts.paidOn}, 'YYYY-MM')`;
  const rows = await db
    .select({
      currency: partnerPayouts.currency,
      month,
      // A clawback is a negative row, so the two directions are split and drawn as two bars: netting them would
      // hide a month that paid 10 000 and took 9 800 back.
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
 * One kind, one page at a time, unlike {@link getPartnerIntroductions}. The partner's own contact and
 * company are left out; their ids come from the caller, which already holds the partner row.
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
        // A test record is no introduction, so the list agrees with the tab's count.
        .where(and(eq(deals.partnerId, partnerId), sql`NOT ${isTestDeal(deals.id)}`))
        // `id` last so the page order is total: rows written in one transaction share a `created_at`, and OFFSET
        // over a partial order can serve one twice and another never.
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
        // `id` last, as above.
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
        // `id` last, as above.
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
        // `id` last, as above.
        .orderBy(desc(companies.createdAt), desc(companies.id))
        .limit(limit)
        .offset(offset);
      return rows.map((c) => ({ id: c.id, label: c.name }));
    }
  }
}

export interface CurrencyTotal {
  currency: string;
  totalCentimes: bigint;
  count: number;
}

/**
 * `toAgree` counts opportunities still waiting for an agreed share; a lost one waits for nothing. Money is
 * per currency, largest first, never summed across currencies. A test record is no introduction.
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
        // A partner paid a fixed amount per won deal has no share to agree.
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
  /** A share agreed deal by deal, or a fixed amount per won deal. */
  commission: CommissionTerms;
  netPaidByCurrency: PartnerCurrencyNet[];
  introduced: { leads: number; contacts: number; companies: number; deals: number };
  confirmedRates: { dealId: string; dealTitle: string; partnerPct: string }[];
  figures: PartnerFigures;
}

/** A test record is no introduction and a payout on one is no payout, as in the portal. */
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

/** True for ever once a payment was made; see {@link dealHasOutstandingPayouts}. */
export async function dealHasPayouts(db: DbOrTx, dealId: string): Promise<boolean> {
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(partnerPayouts)
    .where(eq(partnerPayouts.dealId, dealId));
  return (rows[0]?.n ?? 0) > 0;
}

/**
 * Nets payouts per currency, unlike {@link dealHasPayouts}: a clawback is a negative row and no payout row
 * is ever deleted, so a row count can never go back to none. A guard that tells the operator to claw the
 * payment back first must ask this one.
 */
export async function dealHasOutstandingPayouts(db: DbOrTx, dealId: string): Promise<boolean> {
  const rows = await db
    .select({ net: sql<string>`sum(${partnerPayouts.amountCentimes})::text` })
    .from(partnerPayouts)
    .where(eq(partnerPayouts.dealId, dealId))
    .groupBy(partnerPayouts.currency);
  // Per currency, never across: +500 USD and -500 AED do not cancel.
  return rows.some((r) => BigInt(r.net ?? "0") !== 0n);
}

/**
 * Payouts minus clawbacks, per currency, never one sum: an older deal can hold payouts in two currencies,
 * although `updateDeal` now refuses to change the currency once payouts exist.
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
