import { and, asc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { auditEvents, companies, contacts, partnerLeads, partners, users } from "@/db/schema";
import { orderByColumn, resolveSort } from "@/lib/sort";
import { companyLogo } from "@/modules/brand-kit/logo";
import { lastContactedAt } from "@/modules/leads/repository";
import { phoneMatches, phoneQuery } from "@/modules/search/phone";
import { isTestPartnerLead } from "@/modules/test-records/service";
import type { PartnerLead } from "./service";
import type { CustomListQuery } from "@/modules/custom-fields/lists";
import { isPartnerLeadWorkingStage, PARTNER_LEAD_STATUS_KEY } from "./statuses";
import { optionList } from "@/modules/settings/option-lists";
import { contactNameLike } from "@/modules/search/name";

/** The person's last call, meeting or email, as the Leads list reads it. */
const lastTouchExpr = lastContactedAt(partnerLeads.contactId);

/** A lead still being worked (any status but the two ends). */
const workingExpr = sql`${partnerLeads.status} NOT IN (${PARTNER_LEAD_STATUS_KEY.converted}, ${PARTNER_LEAD_STATUS_KEY.disqualified})`;

/** A working lead whose person has no open task: nobody has a next step. */
const OPEN_TASK = sql`EXISTS (
  SELECT 1 FROM tasks nt
  WHERE nt.contact_id = ${partnerLeads.contactId} AND nt.completed_at IS NULL AND nt.dismissed_at IS NULL
)`;
const needsNextStepExpr = sql`(${workingExpr} AND NOT ${OPEN_TASK})`;

/** The earliest open task with their person: what happens next. One row as json, or null. */
const nextTaskExpr = sql<{ id: string; title: string; dueAt: string | null } | null>`(
  SELECT json_build_object('id', nt.id, 'title', nt.title, 'dueAt', nt.due_at)
  FROM tasks nt
  WHERE nt.contact_id = ${partnerLeads.contactId} AND nt.completed_at IS NULL AND nt.dismissed_at IS NULL
  ORDER BY nt.due_at ASC NULLS LAST, nt.created_at ASC
  LIMIT 1
)`;

/** The tabs of the list: the open ones (every working status), then each status. */
export const PARTNER_LEADS_TO_WORK = "to_work";

/** Whitelisted sortable columns for the partnership-leads list (server ORDER BY). */
const PARTNER_LEAD_SORT_COLUMNS = {
  name: contacts.firstName,
  company: companies.name,
  status: partnerLeads.status,
  location: partnerLeads.location,
  owner: users.name,
  kind: partnerLeads.kind,
  // Never touched sorts as the oldest touch, so it leads an ascending sort.
  lastTouch: sql`coalesce(${lastTouchExpr}, '-infinity'::timestamptz)`,
  createdAt: partnerLeads.createdAt,
  updatedAt: partnerLeads.updatedAt,
} as const;

type PartnerLeadSortKey = keyof typeof PARTNER_LEAD_SORT_COLUMNS;

/**
 * The partner-lead id for this contact under a brand, or null. The CSV import
 * calls this to skip re-creating a partnership lead for a contact that already
 * has one, so re-importing the same list is idempotent per person (the contact
 * is already deduped by mobile/email in `createOrMergeContact`).
 */
export async function findPartnerLeadByContact(
  db: DbOrTx,
  contactId: string,
  brandId: string,
): Promise<string | null> {
  const rows = await db
    .select({ id: partnerLeads.id })
    .from(partnerLeads)
    .where(and(eq(partnerLeads.contactId, contactId), eq(partnerLeads.brandId, brandId)))
    .limit(1);
  return rows[0]?.id ?? null;
}

export interface PartnerLeadRow {
  partnerLead: PartnerLead;
  contactName: string;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  hqPhone: string | null;
  directPhone: string | null;
  linkedinUrl: string | null;
  companyName: string | null;
  ownerName: string | null;
  /** The company's logo from its brand kit, and the person's saved photo. */
  companyLogoUrl: string | null;
  avatarUrl: string | null;
  doNotCall: boolean;
  /** Flagged, or under a flagged company: listed with a badge, left out of every figure. */
  testRecord: boolean;
  /** Their last call, meeting or email (ISO), or null for never. */
  lastTouchAt: string | null;
  /** The earliest open task with their person, or null when nothing is scheduled. */
  nextTask: { id: string; title: string; dueAt: string | null } | null;
  /** A working lead with no open task. */
  needsNextStep: boolean;
  /** The Partner it became, once converted. */
  convertedPartner: { id: string; name: string; status: string } | null;
}

export interface ListPartnerLeadsFilters {
  /** A stage, or `to_work` for the open ones (new and contacted). */
  status?: PartnerLead["status"] | typeof PARTNER_LEADS_TO_WORK;
  kind?: PartnerLead["kind"];
  /** Working leads with no open task only. */
  needsNextStep?: boolean;
  ownerId?: string;
  region?: string;
  query?: string;
  /** Its own fields, from the address or list_partner_leads' `fields` (`custom-fields/lists.ts`, K2). */
  custom?: CustomListQuery;
  sort?: string;
  dir?: string;
  limit?: number;
  /** Rows to skip — the list pages page with this rather than raising the cap. */
  offset?: number;
}

function mapRow(r: {
  partnerLead: PartnerLead;
  firstName: string;
  lastName: string | null;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  hqPhone: string | null;
  directPhone: string | null;
  linkedinUrl: string | null;
  companyName: string | null;
  ownerName: string | null;
  companyBrandKit: unknown;
  avatarUrl: string | null;
  doNotCall: boolean;
  testRecord: boolean;
  lastTouchAt: string | null;
  nextTask: { id: string; title: string; dueAt: string | null } | null;
  needsNextStep: boolean;
  partnerId: string | null;
  partnerName: string | null;
  partnerStatus: string | null;
}): PartnerLeadRow {
  return {
    partnerLead: r.partnerLead,
    contactName: `${r.firstName} ${r.lastName ?? ""}`.trim(),
    jobTitle: r.jobTitle,
    email: r.email,
    phone: r.phone,
    hqPhone: r.hqPhone,
    directPhone: r.directPhone,
    linkedinUrl: r.linkedinUrl,
    companyName: r.companyName,
    ownerName: r.ownerName,
    companyLogoUrl: companyLogo(r.companyBrandKit),
    avatarUrl: r.avatarUrl,
    doNotCall: r.doNotCall,
    testRecord: r.testRecord,
    lastTouchAt: r.lastTouchAt,
    nextTask: r.nextTask,
    needsNextStep: r.needsNextStep,
    convertedPartner: r.partnerId && r.partnerName ? { id: r.partnerId, name: r.partnerName, status: r.partnerStatus ?? "pending" } : null,
  };
}

const SELECTION = {
  partnerLead: partnerLeads,
  firstName: contacts.firstName,
  lastName: contacts.lastName,
  jobTitle: contacts.jobTitle,
  email: contacts.email,
  phone: contacts.phone,
  hqPhone: contacts.hqPhone,
  directPhone: contacts.directPhone,
  linkedinUrl: contacts.linkedinUrl,
  companyName: companies.name,
  ownerName: users.name,
  companyBrandKit: companies.brandKit,
  avatarUrl: contacts.avatarUrl,
  doNotCall: contacts.doNotCall,
  testRecord: sql<boolean>`${isTestPartnerLead(partnerLeads.id)}`,
  lastTouchAt: sql<string | null>`to_char(${lastTouchExpr} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
  nextTask: nextTaskExpr,
  needsNextStep: sql<boolean>`${needsNextStepExpr}`,
  partnerId: partners.id,
  partnerName: partners.name,
  partnerStatus: partners.status,
} as const;

/** The WHERE of the partnership-leads list, shared by the rows, the count and
 *  the funnel — which must describe the same set or the chart above the table
 *  contradicts the table. */
function partnerLeadConditions(filters: ListPartnerLeadsFilters) {
  const conditions = [];
  if (filters.status === PARTNER_LEADS_TO_WORK) conditions.push(workingExpr);
  else if (filters.status) conditions.push(eq(partnerLeads.status, filters.status));
  if (filters.kind) conditions.push(eq(partnerLeads.kind, filters.kind));
  if (filters.needsNextStep) conditions.push(needsNextStepExpr);
  if (filters.ownerId) conditions.push(eq(partnerLeads.ownerId, filters.ownerId));
  if (filters.region) conditions.push(eq(partnerLeads.location, filters.region));
  conditions.push(...(filters.custom?.where ?? []));
  if (filters.query) {
    const q = `%${filters.query}%`;
    // A partnership lead is somebody a partner introduced, so a call back from
    // an unknown number lands here as often as on Leads.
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

/** Partnership-leads list with contact / company / owner joins. */
export async function listPartnerLeads(
  db: DbOrTx,
  filters: ListPartnerLeadsFilters = {},
): Promise<{ rows: PartnerLeadRow[]; total: number }> {
  const conditions = partnerLeadConditions(filters);
  const where = conditions.length ? and(...conditions) : undefined;

  const sort = resolveSort(
    Object.keys(PARTNER_LEAD_SORT_COLUMNS) as PartnerLeadSortKey[],
    { sort: filters.sort, dir: filters.dir },
    { key: "createdAt", dir: "desc" },
  );

  const rows = await db
    .select(SELECTION)
    .from(partnerLeads)
    .innerJoin(contacts, eq(contacts.id, partnerLeads.contactId))
    .leftJoin(companies, eq(companies.id, partnerLeads.companyId))
    .leftJoin(users, eq(users.id, partnerLeads.ownerId))
    .leftJoin(partners, eq(partners.id, partnerLeads.convertedPartnerId))
    .where(where)
    .orderBy(filters.custom?.order ?? orderByColumn(PARTNER_LEAD_SORT_COLUMNS[sort.key], sort.dir, partnerLeads.id))
    .limit(filters.limit ?? 200)
    .offset(filters.offset ?? 0);

  const counted = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(partnerLeads)
    .innerJoin(contacts, eq(contacts.id, partnerLeads.contactId))
    .leftJoin(companies, eq(companies.id, partnerLeads.companyId))
    .where(where);

  return { total: counted[0]?.n ?? rows.length, rows: rows.map(mapRow) };
}

export interface PartnerLeadCounts {
  /** Every lead in each stage under the filters, test records included: the tabs describe the rows they show. */
  byStatus: Record<string, number>;
  all: number;
  /** Every working status. */
  toWork: number;
  /** Working leads with no open task. */
  needsNextStep: number;
  /** Figures, with test records left out: how many there are and how many became partners. */
  figures: { total: number; converted: number; decided: number };
}

/**
 * Every number the Partnership Leads list shows, from one grouped count under
 * every filter EXCEPT the stage (so each tab says what it would show before it
 * is pressed): the tabs, the "needs a next step" cue, and the conversion
 * figure, which leaves test records out as every figure does.
 */
export async function partnerLeadCounts(
  db: DbOrTx,
  filters: Omit<ListPartnerLeadsFilters, "status" | "needsNextStep" | "sort" | "dir" | "limit" | "offset"> = {},
): Promise<PartnerLeadCounts> {
  const conditions = partnerLeadConditions({ ...filters, status: undefined, needsNextStep: false });
  const test = isTestPartnerLead(partnerLeads.id);
  const rows = await db
    .select({
      status: partnerLeads.status,
      n: sql<number>`count(*)::int`,
      real: sql<number>`(count(*) FILTER (WHERE NOT ${test}))::int`,
      needs: sql<number>`(count(*) FILTER (WHERE ${needsNextStepExpr}))::int`,
    })
    .from(partnerLeads)
    .innerJoin(contacts, eq(contacts.id, partnerLeads.contactId))
    .leftJoin(companies, eq(companies.id, partnerLeads.companyId))
    .where(conditions.length ? and(...conditions) : undefined)
    .groupBy(partnerLeads.status);
  // Every status on the list says how many it holds, none included, as the tabs show them.
  const listed = (await optionList(db, "partner_lead_status")).map((s) => [s.key, 0] as const);
  const byStatus: Record<string, number> = Object.fromEntries(listed);
  const real: Record<string, number> = Object.fromEntries(listed);
  let needsNextStep = 0;
  for (const r of rows) {
    byStatus[r.status] = r.n;
    real[r.status] = r.real;
    needsNextStep += r.needs;
  }
  const sum = (counts: Record<string, number>, keep: (status: string) => boolean = () => true) =>
    Object.entries(counts).reduce((n, [status, count]) => (keep(status) ? n + count : n), 0);
  const { converted, disqualified } = PARTNER_LEAD_STATUS_KEY;
  return {
    byStatus,
    all: sum(byStatus),
    toWork: sum(byStatus, isPartnerLeadWorkingStage),
    needsNextStep,
    figures: {
      total: sum(real),
      converted: real[converted] ?? 0,
      decided: (real[converted] ?? 0) + (real[disqualified] ?? 0),
    },
  };
}

/** One stage a partnership lead reached, from its audit trail: created, moved, converted or disqualified. */
export interface PartnerLeadMove {
  status: PartnerLead["status"];
  at: Date;
  actorUserId: string | null;
}

export interface PartnerLeadDetail extends PartnerLeadRow {
  /** Every stage it reached, oldest first: what the stage journey and "in this stage" read. */
  moves: PartnerLeadMove[];
}

export async function getPartnerLeadDetail(
  db: DbOrTx,
  id: string,
): Promise<PartnerLeadDetail | null> {
  const [rows, audit] = await Promise.all([
    db
      .select(SELECTION)
      .from(partnerLeads)
      .innerJoin(contacts, eq(contacts.id, partnerLeads.contactId))
      .leftJoin(companies, eq(companies.id, partnerLeads.companyId))
      .leftJoin(users, eq(users.id, partnerLeads.ownerId))
      .leftJoin(partners, eq(partners.id, partnerLeads.convertedPartnerId))
      .where(eq(partnerLeads.id, id))
      .limit(1),
    db
      .select({ after: auditEvents.after, at: auditEvents.createdAt, actorUserId: auditEvents.actorUserId })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.entityType, "partner_lead"),
          eq(auditEvents.entityId, id),
          inArray(auditEvents.action, [
            "partner_lead.created",
            "partner_lead.stage_changed",
            "partner_lead.converted",
            "partner_lead.disqualified",
          ]),
        ),
      )
      .orderBy(asc(auditEvents.createdAt)),
  ]);
  const r = rows[0];
  if (!r) return null;
  const moves = audit.flatMap((a) => {
    const status = a.after?.status;
    return typeof status === "string" ? [{ status, at: a.at, actorUserId: a.actorUserId } as PartnerLeadMove] : [];
  });
  // A lead older than its audit trail still began at the start, the day it was made.
  const { start } = PARTNER_LEAD_STATUS_KEY;
  if (moves[0]?.status !== start) moves.unshift({ status: start, at: r.partnerLead.createdAt, actorUserId: null });
  return { ...mapRow(r), moves };
}
