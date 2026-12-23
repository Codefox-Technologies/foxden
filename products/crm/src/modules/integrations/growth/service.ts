import { and, eq, isNull, sql } from "drizzle-orm";
import {
  GROWTH_COMPANIES_DEFAULT_PAGE,
  GROWTH_COMPANIES_MAX_PAGE,
  GROWTH_CONTACTS_DEFAULT_PAGE,
  GROWTH_CONTACTS_MAX_PAGE,
  GROWTH_DEALS_DEFAULT_PAGE,
  type GrowthAllowEmailRequest,
  type GrowthAllowEmailResponse,
  type GrowthCompaniesRequest,
  type GrowthCompaniesResponse,
  type GrowthCompany,
  GROWTH_DEALS_MAX_PAGE,
  GROWTH_TIMELINE_KINDS,
  type GrowthContact,
  type GrowthContactsRequest,
  type GrowthContactsResponse,
  type GrowthDeal,
  type GrowthDealsRequest,
  type GrowthDealsResponse,
  type GrowthUnsubscribeRequest,
  type GrowthUnsubscribeResponse,
} from "@codefox/shared/contracts/growth-fennec.ts";
import { normalizeEmail } from "@/common/normalize";
import { PHONE_REGIONS, type PhoneRegion } from "@/common/phone-regions";
import { businessTimeZone, env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { contacts, users } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { askKeptUnsubscribe, emailStopOf, liftKeptUnsubscribe, liftStop } from "@/modules/messaging/unsubscribe";
import { getSettings } from "@/modules/settings/registry";
import { isTestDeal } from "@/modules/test-records/service";

/** Also the source of its timeline events (`lib/activity-source.ts`). */
export const GROWTH_SOURCE = "growth";
export const GROWTH_UNSUBSCRIBE_ACTION = "contact.unsubscribed_by_growth";
export const GROWTH_ALLOW_EMAIL_ACTION = "contact.email_allowed_by_growth";

const origin = () => env().APP_ORIGIN.replace(/\/+$/, "");

/**
 * Postgres' own microseconds, as text: a JS Date keeps only milliseconds, and a cursor must name a row's
 * stamp exactly.
 */
const US = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;

/** A position in `(updated_at, id)` order. Opaque to Growth. */
interface Position {
  at: string;
  id: string;
}

export function encodeGrowthCursor(p: Position): string {
  return Buffer.from(`${p.at}|${p.id}`, "utf8").toString("base64url");
}

/** Null for none, "invalid" for one Fennec did not give. */
export function decodeGrowthCursor(raw: string | null | undefined): Position | null | "invalid" {
  if (!raw) return null;
  const text = Buffer.from(raw, "base64url").toString("utf8");
  const bar = text.indexOf("|");
  const at = text.slice(0, bar);
  const id = text.slice(bar + 1);
  if (bar < 0 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(at) || !/^[A-Za-z0-9_.:-]{1,120}$/.test(id)) return "invalid";
  return { at, id };
}

/**
 * The instant before which every change to a contact or a deal is committed and visible to a read that
 * starts after this one. Triggers stamp `updated_at` at the moment of the write, never earlier than the
 * writer's transaction began, so a row stamped before the start of every open writing transaction is
 * final. This must be a statement of its own, before the page's, so the page's snapshot holds whatever
 * finished. A writer may set the stamp itself a moment early, so the horizon is held `WRITER_SLACK_MS`
 * back; one set further in the past is left to Growth's daily full read. `blind`: a writing transaction
 * whose start Postgres hides from this login, so nothing can be called complete and the caller answers no
 * further than its cursor.
 */
/** How far before its statement an app's own "now" may be taken. */
export const WRITER_SLACK_MS = 2_000;

async function horizon(db: DbOrTx): Promise<{ horizon: string; blind: boolean }> {
  const [row] = (await db.execute(sql`
    SELECT to_char((least(statement_timestamp(), min(a.xact_start)) - ${sql.raw(`interval '${WRITER_SLACK_MS} milliseconds'`)}) AT TIME ZONE 'UTC', ${sql.raw(US)}) AS horizon,
           coalesce(bool_or(a.xact_start IS NULL), false) AS blind
    FROM pg_stat_activity a
    WHERE a.datname = current_database() AND a.pid <> pg_backend_pid()
      -- Another login's session shows its transaction id but neither its start nor its kind: it counts, unseen.
      AND (a.backend_type = 'client backend' OR a.backend_type IS NULL) AND a.backend_xid IS NOT NULL`)) as unknown as Array<{ horizon: string; blind: boolean }>;
  return { horizon: row!.horizon, blind: row!.blind };
}

interface ContactRow {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
  company: string | null;
  job_title: string | null;
  lead_source: string | null;
  lead_stage: string | null;
  company_id: string | null;
  email_unsubscribed_at: string | null;
  archived_at: string | null;
  made_by_tool: boolean;
  tool_changed_at: string | null;
  tool_fields_changed_at: string | null;
  location: string | null;
  normalized_phone: string | null;
  has_phone: boolean;
  do_not_call: boolean;
  linkedin_url: string | null;
  owner_email: string | null;
  lead_id: string | null;
  /** Through the company's website, not an import or a prospect list. */
  inbound: boolean | null;
  k: string;
}

const cut = (v: string | null, max: number): string | null => (v === null ? null : v.length > max ? v.slice(0, max) : v);

/**
 * By its calling code, never the number itself: null where the code is shared (`+1` is the US and Canada)
 * or unknown.
 */
export function phoneCountryOf(e164: string | null): string | null {
  if (!e164?.startsWith("+")) return null;
  const digits = e164.slice(1);
  let best: { code: string; length: number; shared: boolean } | null = null;
  for (const r of Object.values(PHONE_REGIONS) as PhoneRegion[]) {
    if (!r.callingCode || !digits.startsWith(r.callingCode)) continue;
    const length = r.callingCode.length;
    if (!best || length > best.length) best = { code: r.code, length, shared: false };
    else if (length === best.length && r.code !== best.code) best.shared = true;
  }
  return best && !best.shared ? best.code : null;
}

/** Only an http(s) link. */
const profileUrl = (v: string | null): string | null => (v && /^https?:\/\/\S{1,1990}$/i.test(v.trim()) ? v.trim() : null);

function answerOf(r: ContactRow): GrowthContact {
  return {
    id: r.id,
    email: r.email.trim(),
    firstName: cut(r.first_name || null, 200),
    lastName: cut(r.last_name || null, 200),
    company: cut(r.company, 300),
    jobTitle: cut(r.job_title, 300),
    leadSource: cut(r.lead_source, 200),
    leadStage: r.lead_stage,
    // Growth's lead scoring groups people into accounts by it.
    companyId: r.company_id,
    unsubscribedAt: r.email_unsubscribed_at,
    archivedAt: r.archived_at,
    updatedAt: r.k,
    url: `${origin()}/contacts/${encodeURIComponent(r.id)}`,
    // Written by an assistant over MCP: Growth holds such a contact for a person's look.
    madeByTool: r.made_by_tool,
    byToolAt: r.tool_changed_at,
    fieldsByToolAt: r.tool_fields_changed_at,
    // Never a phone number, only whether there is one and its country.
    country: cut(r.location?.trim() || null, 200),
    phoneCountry: phoneCountryOf(r.normalized_phone),
    hasPhone: r.has_phone,
    doNotCall: r.do_not_call,
    linkedinUrl: profileUrl(r.linkedin_url),
    // Fennec keeps no verdict of its own on an address.
    emailStatus: null,
    ownerEmail: r.owner_email,
    leadId: r.lead_id,
    inbound: r.inbound === true,
  };
}

/**
 * "They asked": the newest lead was made by Fennec's own capture, the only code that writes these
 * `source_detail` values. A lead a tool, a person or an import made never counts, whatever its source
 * says.
 */
const INBOUND = sql`(nl.source = 'website' AND (nl.source_detail IN ('contact-form', 'culpeo-chat') OR nl.source_detail LIKE 'Arctic booking: %'))`;

const COLUMNS = sql`
  c.id, c.email, c.first_name, c.last_name, co.name AS company, c.company_id, c.job_title, c.lead_source,
  (SELECT l.status FROM leads l WHERE l.contact_id = c.id ORDER BY l.created_at DESC, l.id DESC LIMIT 1) AS lead_stage,
  to_char(c.email_unsubscribed_at AT TIME ZONE 'UTC', ${sql.raw(US)}) AS email_unsubscribed_at,
  to_char(c.archived_at AT TIME ZONE 'UTC', ${sql.raw(US)}) AS archived_at,
  c.made_by_tool, to_char(c.tool_changed_at AT TIME ZONE 'UTC', ${sql.raw(US)}) AS tool_changed_at,
  to_char(c.tool_fields_changed_at AT TIME ZONE 'UTC', ${sql.raw(US)}) AS tool_fields_changed_at,
  c.location, c.normalized_phone, (coalesce(c.phone, c.phone_hq, c.phone_direct) IS NOT NULL) AS has_phone, c.do_not_call, c.linkedin_url,
  nl.id AS lead_id, (SELECT lower(u.email) FROM users u WHERE u.id = nl.owner_id) AS owner_email, ${INBOUND} AS inbound,
  to_char(c.updated_at AT TIME ZONE 'UTC', ${sql.raw(US)}) AS k`;

const NEWEST_LEAD = sql`LEFT JOIN LATERAL (SELECT l.id, l.owner_id, l.source, l.source_detail FROM leads l WHERE l.contact_id = c.id ORDER BY l.created_at DESC, l.id DESC LIMIT 1) nl ON true`;

/**
 * The contacts with an address changed after `cursor`, in `(updated_at, id)` order, up to the horizon.
 * With `ids`, which of those contacts Fennec still has. Reads only.
 */
export async function contactsForGrowth(db: Db, input: GrowthContactsRequest): Promise<GrowthContactsResponse | { error: "invalid_cursor" }> {
  if (input.ids?.length) {
    const rows = (await db.execute(sql`
      SELECT ${COLUMNS} FROM contacts c LEFT JOIN companies co ON co.id = c.company_id ${NEWEST_LEAD}
      WHERE c.id IN (${sql.join(input.ids.map((id) => sql`${id}`), sql`, `)}) AND c.normalized_email IS NOT NULL
      ORDER BY c.updated_at, c.id`)) as unknown as ContactRow[];
    const now = new Date().toISOString();
    return { contacts: rows.map(answerOf), next: input.cursor ?? null, more: false, horizon: now, asOf: now, timelineKinds: [...GROWTH_TIMELINE_KINDS] };
  }
  const limit = Math.min(Math.max(1, input.limit ?? GROWTH_CONTACTS_DEFAULT_PAGE), GROWTH_CONTACTS_MAX_PAGE);
  const page = await keysetPage(db, input.cursor, limit, async (until, from, take) =>
    (await db.execute(sql`
      SELECT ${COLUMNS} FROM contacts c LEFT JOIN companies co ON co.id = c.company_id ${NEWEST_LEAD}
      WHERE c.normalized_email IS NOT NULL
        AND c.updated_at < ${until}::timestamptz
        ${from ? sql`AND (c.updated_at, c.id) > (${from.at}::timestamptz, ${from.id})` : sql``}
      ORDER BY c.updated_at, c.id
      LIMIT ${take}`)) as unknown as ContactRow[]);
  if ("error" in page) return page;
  return {
    contacts: page.rows.map(answerOf),
    next: page.next,
    more: page.more,
    horizon: page.horizon,
    asOf: page.asOf,
    // A newer Growth sends only these.
    timelineKinds: [...GROWTH_TIMELINE_KINDS],
  };
}

/**
 * The keyset both of Growth's mirrors read, below the horizon. `read` returns at most `take` rows, each
 * with its stamp as `k` to Postgres' microsecond. It must be a statement of its own, after the horizon's,
 * so its snapshot holds everything that finished before the horizon.
 */
async function keysetPage<R extends { id: string; k: string }>(
  db: Db,
  cursor: string | null | undefined,
  limit: number,
  read: (until: string, from: Position | null, take: number) => Promise<R[]>,
): Promise<{ rows: R[]; next: string | null; more: boolean; horizon: string; asOf: string } | { error: "invalid_cursor" }> {
  const from = decodeGrowthCursor(cursor);
  if (from === "invalid") return { error: "invalid_cursor" };
  const { horizon: until, blind } = await horizon(db);
  const asOf = new Date().toISOString();
  if (blind) {
    // Something is writing whose start this login cannot see: answer nothing past the cursor.
    return { rows: [], next: cursor ?? null, more: false, horizon: from?.at ?? "1970-01-01T00:00:00.000000Z", asOf };
  }
  const rows = await read(until, from, limit + 1);
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { rows: page, next: last ? encodeGrowthCursor({ at: last.k, id: last.id }) : (cursor ?? null), more, horizon: until, asOf };
}

interface CompanyRow {
  id: string;
  name: string;
  website: string | null;
  vertical: string | null;
  company_size: string | null;
  location: string | null;
  is_test: boolean;
  k: string;
}

/** As typed ("harbour.example", "https://www.harbour.example/about"), or null. */
export function websiteHost(website: string | null): string | null {
  const raw = website?.trim();
  if (!raw) return null;
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
    return host && host.length <= 253 ? host : null;
  } catch {
    return null;
  }
}

function companyOf(r: CompanyRow): GrowthCompany {
  return {
    id: r.id,
    name: cut(r.name.trim() || r.id, 300)!,
    websiteHost: websiteHost(r.website),
    vertical: cut(r.vertical, 200),
    companySize: cut(r.company_size, 100),
    location: cut(r.location, 300),
    isTest: r.is_test,
    updatedAt: r.k,
    url: `${origin()}/companies/${encodeURIComponent(r.id)}`,
  };
}

const COMPANY_COLUMNS = sql`
  co.id, co.name, co.website, co.vertical, co.company_size, co.location, co.is_test,
  to_char(co.updated_at AT TIME ZONE 'UTC', ${sql.raw(US)}) AS k`;

/**
 * Every company changed after `cursor`, up to the horizon; with `ids`, which of them Fennec still has.
 * Only what groups people into an account: no notes, phone, owner, brand kit or custom fields. Reads only.
 */
export async function companiesForGrowth(db: Db, input: GrowthCompaniesRequest): Promise<GrowthCompaniesResponse | { error: "invalid_cursor" }> {
  if (input.ids?.length) {
    const rows = (await db.execute(sql`
      SELECT ${COMPANY_COLUMNS} FROM companies co WHERE co.id IN (${sql.join(input.ids.map((id) => sql`${id}`), sql`, `)}) ORDER BY co.updated_at, co.id`)) as unknown as CompanyRow[];
    const now = new Date().toISOString();
    return { companies: rows.map(companyOf), next: input.cursor ?? null, more: false, horizon: now, asOf: now };
  }
  const limit = Math.min(Math.max(1, input.limit ?? GROWTH_COMPANIES_DEFAULT_PAGE), GROWTH_COMPANIES_MAX_PAGE);
  const page = await keysetPage(db, input.cursor, limit, async (until, from, take) =>
    (await db.execute(sql`
      SELECT ${COMPANY_COLUMNS} FROM companies co
      WHERE co.updated_at < ${until}::timestamptz
        ${from ? sql`AND (co.updated_at, co.id) > (${from.at}::timestamptz, ${from.id})` : sql``}
      ORDER BY co.updated_at, co.id
      LIMIT ${take}`)) as unknown as CompanyRow[]);
  if ("error" in page) return page;
  return { companies: page.rows.map(companyOf), next: page.next, more: page.more, horizon: page.horizon, asOf: page.asOf };
}

interface DealRow {
  id: string;
  title: string;
  status: GrowthDeal["status"];
  value_centimes: string | null;
  currency: string | null;
  opened_at: string;
  won_at: string | null;
  lost_at: string | null;
  signed_at: string | null;
  contact_ids: string[];
  company_id: string | null;
  company_name: string | null;
  is_test: boolean;
  pipeline_id: string | null;
  stage_id: string | null;
  stage_entered_at: string | null;
  k: string;
}

/** Its primary contact first, then the others in the order they were added. */
const DEAL_PEOPLE = 50;

const DEAL_COLUMNS = sql`
  d.id, d.title, d.status, d.value_centimes::text AS value_centimes, d.currency,
  to_char(d.created_at AT TIME ZONE 'UTC', ${sql.raw(US)}) AS opened_at,
  to_char(d.won_at AT TIME ZONE 'UTC', ${sql.raw(US)}) AS won_at,
  to_char(d.lost_at AT TIME ZONE 'UTC', ${sql.raw(US)}) AS lost_at,
  to_char(d.sow_signed_at AT TIME ZONE 'UTC', ${sql.raw(US)}) AS signed_at,
  ARRAY[d.contact_id] || ARRAY(
    SELECT dc.contact_id FROM deal_contacts dc
    WHERE dc.deal_id = d.id AND dc.contact_id <> d.contact_id
    ORDER BY dc.created_at, dc.contact_id
    LIMIT ${DEAL_PEOPLE - 1}) AS contact_ids,
  d.company_id, co.name AS company_name,
  ${isTestDeal(sql`d.id`)} AS is_test,
  d.pipeline_id, d.stage_id, to_char(d.stage_entered_at AT TIME ZONE 'UTC', ${sql.raw(US)}) AS stage_entered_at,
  to_char(d.updated_at AT TIME ZONE 'UTC', ${sql.raw(US)}) AS k`;

function dealOf(r: DealRow, defaultCurrency: string): GrowthDeal {
  const currency = r.currency?.trim().toUpperCase() ?? "";
  return {
    id: r.id,
    title: cut(r.title, 300)!,
    status: r.status,
    // Stored as bigint cents, sent as the contract's minor units.
    valueMinor: r.value_centimes === null ? null : Number(r.value_centimes),
    currency: /^[A-Z]{3}$/.test(currency) ? currency : defaultCurrency,
    openedAt: r.opened_at,
    wonAt: r.won_at,
    lostAt: r.lost_at,
    signedAt: r.signed_at,
    contactIds: r.contact_ids,
    companyId: r.company_id,
    companyName: cut(r.company_name, 300),
    isTest: r.is_test,
    updatedAt: r.k,
    url: `${origin()}/deals/${encodeURIComponent(r.id)}`,
    pipelineId: r.pipeline_id,
    stageId: r.stage_id,
    stageEnteredAt: r.stage_entered_at,
  };
}

/** In Fennec's order, archived ones marked. */
/** The most the contract lets a page carry, live ones first, so a long history never fails the deals door. */
const STAGE_LIST_LIMITS = { pipelines: 100, stages: 200, leadStages: 100 } as const;

async function stageLists(db: Db): Promise<Pick<GrowthDealsResponse, "pipelines" | "leadStages">> {
  const pipes = (await db.execute(sql`
    SELECT p.id, p.name, p.archived_at IS NOT NULL AS archived,
      coalesce((SELECT json_agg(x.o ORDER BY x.position, x.id) FROM (
        SELECT json_build_object('id', s.id, 'name', s.name, 'position', s.position, 'won', s.is_won, 'lost', s.is_lost, 'archived', s.archived_at IS NOT NULL) AS o,
          s.archived_at IS NOT NULL AS archived, s.position, s.id
        FROM pipeline_stages s WHERE s.pipeline_id = p.id ORDER BY s.archived_at IS NOT NULL, s.position, s.id LIMIT ${STAGE_LIST_LIMITS.stages}) x), '[]'::json) AS stages
    FROM pipelines p ORDER BY p.archived_at IS NOT NULL, p.position, p.id LIMIT ${STAGE_LIST_LIMITS.pipelines}`)) as unknown as NonNullable<GrowthDealsResponse["pipelines"]>;
  const leadStages = (await db.execute(sql`
    SELECT key, label AS name, position FROM option_list_items WHERE list = 'lead_stage' ORDER BY position, key LIMIT ${STAGE_LIST_LIMITS.leadStages}`)) as unknown as NonNullable<GrowthDealsResponse["leadStages"]>;
  return { pipelines: pipes.map((p) => ({ ...p, name: cut(p.name, 200)!, stages: p.stages.map((s) => ({ ...s, name: cut(s.name, 200)! })) })), leadStages: leadStages.map((l) => ({ ...l, name: cut(l.name, 200)! })) };
}

/**
 * Every deal changed after `cursor`, up to the horizon; with `ids`, which of them Fennec still has. A
 * trigger also stamps a deal when a person is attached to it or detached. The answer carries the
 * instance's default currency and business time zone, so Growth's months are Fennec's. Reads only.
 */
export async function dealsForGrowth(db: Db, input: GrowthDealsRequest): Promise<GrowthDealsResponse | { error: "invalid_cursor" }> {
  const { defaultCurrency } = await getSettings(db);
  // After the settings read, which remembers the zone the instance chose (`common/time-zone.ts`).
  const timeZone = businessTimeZone();
  if (input.ids?.length) {
    const rows = (await db.execute(sql`
      SELECT ${DEAL_COLUMNS} FROM deals d LEFT JOIN companies co ON co.id = d.company_id
      WHERE d.id IN (${sql.join(input.ids.map((id) => sql`${id}`), sql`, `)})
      ORDER BY d.updated_at, d.id`)) as unknown as DealRow[];
    const now = new Date().toISOString();
    return { deals: rows.map((r) => dealOf(r, defaultCurrency)), next: input.cursor ?? null, more: false, horizon: now, asOf: now, defaultCurrency, timeZone, ...(await stageLists(db)) };
  }
  const limit = Math.min(Math.max(1, input.limit ?? GROWTH_DEALS_DEFAULT_PAGE), GROWTH_DEALS_MAX_PAGE);
  const page = await keysetPage(db, input.cursor, limit, async (until, from, take) =>
    (await db.execute(sql`
      SELECT ${DEAL_COLUMNS} FROM deals d LEFT JOIN companies co ON co.id = d.company_id
      WHERE d.updated_at < ${until}::timestamptz
        ${from ? sql`AND (d.updated_at, d.id) > (${from.at}::timestamptz, ${from.id})` : sql``}
      ORDER BY d.updated_at, d.id
      LIMIT ${take}`)) as unknown as DealRow[]);
  if ("error" in page) return page;
  return {
    deals: page.rows.map((r) => dealOf(r, defaultCurrency)),
    next: page.next,
    more: page.more,
    horizon: page.horizon,
    asOf: page.asOf,
    defaultCurrency,
    timeZone,
    ...(await stageLists(db)),
  };
}

const STOP = { id: contacts.id, normalizedEmail: contacts.normalizedEmail, emailUnsubscribedAt: contacts.emailUnsubscribedAt };

/**
 * Sets `email_unsubscribed_at` when it is not set, and records in the audit log that Growth asked and why.
 * Found by Fennec's id, else by the address. Safe to ask twice: the flag keeps its first time. A later ask
 * while the flag stands is kept in the audit log, so taking back the earlier one never lifts it
 * (`allowEmailForGrowth`). It never clears the flag.
 */
export const unsubscribeForGrowth = (db: Db, input: GrowthUnsubscribeRequest): Promise<GrowthUnsubscribeResponse> =>
  db.transaction((tx) => unsubscribeForGrowthIn(tx, input));

/** Inside the caller's transaction. */
export async function unsubscribeForGrowthIn(tx: DbOrTx, input: GrowthUnsubscribeRequest): Promise<GrowthUnsubscribeResponse> {
  const byId = input.contactId
    ? await tx.select(STOP).from(contacts).where(eq(contacts.id, input.contactId)).for("update").limit(1)
    : [];
  const email = normalizeEmail(input.email ?? null);
  const [found] = byId.length || !email
    ? byId
    : await tx.select(STOP).from(contacts).where(eq(contacts.normalizedEmail, email)).for("update").limit(1);
  if (!found) {
    if (email) await askKeptUnsubscribe(tx, email, { by: GROWTH_SOURCE, reason: input.reason, at: input.at });
    return { found: false, contactId: null, unsubscribedAt: null, changed: false };
  }
  const stop = await emailStopOf(tx, found);
  const address = email ?? found.normalizedEmail;
  const entry = (again: boolean) =>
    writeAudit(tx, {
      actorUserId: null,
      action: GROWTH_UNSUBSCRIBE_ACTION,
      entityType: "contact",
      entityId: found.id,
      after: { by: GROWTH_SOURCE, reason: input.reason, at: input.at, email: address, ...(again ? { again } : {}) },
    });
  if (stop) {
    const known = stop.asked.some((a) => a.by === GROWTH_SOURCE && (a.email ?? address) === address && a.at !== null && Date.parse(a.at) >= Date.parse(input.at));
    if (!known) await entry(true);
    return { found: true, contactId: found.id, unsubscribedAt: stop.since.toISOString(), changed: false };
  }
  const at = new Date();
  await tx.update(contacts).set({ emailUnsubscribedAt: at }).where(eq(contacts.id, found.id));
  await entry(false);
  return { found: true, contactId: found.id, unsubscribedAt: at.toISOString(), changed: true };
}

/**
 * The flag is lifted only when that ask set it, or an earlier one of Growth's for the same address, and
 * nothing else asks for the stop. The person's own use of Fennec's link, a flag with no record of who set
 * it, a later ask of Growth's, or an ask for another address each keep it; a person who can manage Fennec
 * can lift it on the contact's page. Safe to ask twice. The audit entry names who took it back in Growth,
 * and when.
 */
export async function allowEmailForGrowth(db: Db, input: GrowthAllowEmailRequest): Promise<GrowthAllowEmailResponse> {
  const email = normalizeEmail(input.email);
  if (!email) return { state: "nobody" };
  return db.transaction(async (tx) => {
    const [found] = await tx.select(STOP).from(contacts).where(eq(contacts.normalizedEmail, email)).for("update").limit(1);
    const [person] = input.liftedBy
      ? await tx.select({ id: users.id }).from(users).where(and(sql`lower(${users.email}) = ${input.liftedBy}`, isNull(users.disabledAt))).limit(1)
      : [];
    const entry = {
      actorUserId: person?.id ?? null,
      action: GROWTH_ALLOW_EMAIL_ACTION,
      after: { by: GROWTH_SOURCE, at: input.at, liftedAt: input.liftedAt, liftedBy: input.liftedBy ?? "the person themselves" },
    };
    // Their record may be deleted and the no still kept for the address: the same rule takes it back.
    if (!found) return { state: (await liftKeptUnsubscribe(tx, email, { by: GROWTH_SOURCE, at: input.at }, entry)) ?? "nobody" };
    const stop = await emailStopOf(tx, found);
    if (!stop) return { state: "allowed" };
    const takenBack = stop.asked.every((a) => a.by === GROWTH_SOURCE && (a.email ?? email) === email && a.at !== null && Date.parse(a.at) <= Date.parse(input.at));
    if (stop.link || !stop.setBy || !takenBack) return { state: "kept" };
    await liftStop(tx, found.id, stop, entry);
    return { state: "allowed" };
  });
}
